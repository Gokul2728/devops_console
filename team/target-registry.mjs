import { createHash, createPrivateKey } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { isIP } from 'node:net';
import { ConfigurationError } from './runtime.mjs';

export const pilotLimits = Object.freeze({ ms:30000, rows:1000, bytes:5 * 1024 * 1024 });
const identifier = /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const validId = value => typeof value === 'string' && identifier.test(value) &&
  !['__proto__','constructor','prototype'].includes(value);
const integer = (value,min,max) => Number.isSafeInteger(value) && value >= min && value <= max;
const cleanText = (value,max) => typeof value === 'string' && value.trim().length && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const allowedKeys = (obj,keys) => record(obj) && Object.keys(obj).every(key => keys.includes(key));
function requireConfig(ok, hint) {
  if (!ok) throw new ConfigurationError('Invalid OPSDECK_TARGET_REGISTRY: ' + hint + '.');
}
async function fileValue(path, hint) {
  requireConfig(typeof path === 'string' && isAbsolute(path), hint + ' requires an absolute mounted file path');
  try { return await readFile(path,'utf8'); }
  catch { throw new ConfigurationError('Cannot read ' + hint + ' in OPSDECK_TARGET_REGISTRY.'); }
}

// Only deployment-owned records can introduce hosts, object names, repository IDs or key paths.
export async function loadTargetRegistry(text, control = {}) {
  const targets = new Map();
  const limits = { ...pilotLimits };
  if (text === undefined) return { targets,limits };
  let config;
  try { config = JSON.parse(text); }
  catch { throw new ConfigurationError('OPSDECK_TARGET_REGISTRY must be JSON.'); }
  requireConfig(allowedKeys(config,['limits','targets']) && Array.isArray(config.targets) && config.targets.length <= 256,'expected a targets array');
  if (config.limits !== undefined) {
    requireConfig(allowedKeys(config.limits,Object.keys(limits)),'unexpected limits');
    for (const [key,value] of Object.entries(config.limits)) {
      requireConfig(integer(value,key === 'bytes' ? 4096 : 1,pilotLimits[key]),'limit outside pilot range: '+key);
      limits[key] = value;
    }
  }
  for (const raw of config.targets) {
    const common = ['id','workspace','label','environment','provider'];
    requireConfig(record(raw) && typeof raw.id === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(raw.id) &&
      typeof raw.workspace === 'string' && uuid.test(raw.workspace) && cleanText(raw.label,100) &&
      ['development','staging','production'].includes(raw.environment),'invalid target identity, label or environment');
    const target = Object.fromEntries(common.map(key => [key,raw[key]]));
    const key = target.workspace + '/' + target.id;
    requireConfig(!targets.has(key),'duplicate workspace target ID');
    let privateKey;
    if (target.provider === 'github') {
      requireConfig(allowedKeys(raw,[...common,'appId','privateKeyFile','installationId','repository','repositoryId','workflows']) &&
        [raw.appId,raw.installationId,raw.repositoryId].every(v => integer(v,1,Number.MAX_SAFE_INTEGER)) &&
        typeof raw.repository === 'string' && /^[\w-]+\/[\w.-]+$/.test(raw.repository) &&
        !['.','..'].includes(raw.repository.split('/')[1]),'invalid GitHub App/repository registration');
      const workflows = raw.workflows ?? {};
      requireConfig(record(workflows) && Object.entries(workflows).every(([id,label]) => /^[1-9]\d*$/.test(id) && cleanText(label,100)),'invalid workflow mapping');
      Object.assign(target,{appId:raw.appId,installationId:raw.installationId,repositoryId:raw.repositoryId,repository:raw.repository,workflows});
      privateKey = await fileValue(raw.privateKeyFile,'GitHub App key');
      try { requireConfig(createPrivateKey(privateKey).asymmetricKeyType === 'rsa','expected an RSA GitHub App key'); }
      catch { throw new ConfigurationError('Invalid GitHub App signing key in OPSDECK_TARGET_REGISTRY.'); }
    } else {
      const pg = target.provider === 'postgresql';
      requireConfig((pg || target.provider === 'mongodb') &&
        allowedKeys(raw,[...common,'host','port','database','username','objects','caFile',...(!pg ? ['authSource'] : [])]),'unsupported database registration');
      requireConfig(typeof raw.host === 'string' && raw.host.length <= 253 &&
        (isIP(raw.host) || raw.host.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part))) &&
        integer(raw.port,1,65535) && validId(raw.database) && cleanText(raw.username,128),'invalid database endpoint or identity');
      requireConfig(!(pg && raw.database === control.database && raw.port === Number(control.port) &&
        raw.host.toLowerCase() === control.host?.toLowerCase()),'the control-plane database cannot be enrolled');
      requireConfig(Array.isArray(raw.objects) && raw.objects.length > 0 && raw.objects.length <= 64,'list 1-64 approved objects');
      const names = new Set();
      const objects = raw.objects.map(obj => {
        requireConfig(allowedKeys(obj,pg ? ['schema','name','fields'] : ['name','fields']) && validId(obj.name) &&
          (!pg || (validId(obj.schema) && !/^(?:pg_|information_schema$)/i.test(obj.schema))) &&
          Array.isArray(obj.fields) && obj.fields.length > 0 && obj.fields.length <= 64 &&
          obj.fields.every(validId) && new Set(obj.fields).size === obj.fields.length,'invalid approved object or fields');
        const name = pg ? obj.schema+'.'+obj.name : obj.name;
        requireConfig(!names.has(name),'duplicate approved object');
        names.add(name);
        return { ...(pg ? {schema:obj.schema} : {}),name:obj.name,fields:obj.fields };
      });
      if (!pg && raw.authSource !== undefined) requireConfig(validId(raw.authSource),'invalid MongoDB authentication database');
      Object.assign(target,{host:raw.host.toLowerCase(),port:raw.port,database:raw.database,username:raw.username,objects});
      if (!pg) target.authSource = raw.authSource ?? raw.database;
      if (raw.caFile !== undefined) target.ca = await fileValue(raw.caFile,'database CA');
    }
    // Repointing a registration must not forward old credentials to a different endpoint.
    target.digest = createHash('sha256').update(JSON.stringify(target)).digest('hex');
    if (privateKey) target.privateKey = privateKey;
    targets.set(key,target);
  }
  return { targets,limits };
}
