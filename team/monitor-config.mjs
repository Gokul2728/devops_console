import { createHash } from 'node:crypto';
import { TeamError } from './errors.mjs';

const object = (value,keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).every(key => keys.includes(key));
const matches = (value,re) => typeof value === 'string' && re.test(value);
const awsIdentity = value => matches(value.region,/^[a-z]{2}(?:-[a-z]+){1,3}-[1-9][0-9]?$/) &&
  matches(value.roleArn,/^arn:aws:iam::[0-9]{12}:role\/[\w+=,.@/-]{1,200}$/);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const stream = value => object(value,['group','name']) && matches(value.group,/^[\w./#-]{1,256}$/) &&
  matches(value.name,/^[\w./#-]{1,256}$/);
const email = value => matches(value,/^[^\s@<>;,]{1,64}@[A-Za-z0-9.-]{3,190}$/);

export function awsRegistration(value,ensure) {
  if (value === undefined) return null;
  ensure(object(value,['region','roleArn','instanceId','dbInstanceIdentifier','volumeIds','workloadLog','releaseLog']) &&
    awsIdentity(value) && matches(value.instanceId,/^i-(?:[0-9a-f]{8}|[0-9a-f]{17})$/) &&
    (value.dbInstanceIdentifier === undefined || matches(value.dbInstanceIdentifier,/^[a-z][a-z0-9-]{0,62}$/)) &&
    (value.workloadLog === undefined || stream(value.workloadLog)) &&
    (value.releaseLog === undefined || stream(value.releaseLog)),'invalid AWS monitoring registration');
  const {volumeIds = [],...fields} = value;
  ensure(Array.isArray(volumeIds) && volumeIds.length <= 4 && new Set(volumeIds).size === volumeIds.length &&
    volumeIds.every(id => matches(id,/^vol-(?:[0-9a-f]{8}|[0-9a-f]{17})$/)),'invalid AWS monitored volume IDs');
  return {...fields,volumeIds,digest:hash({...fields,volumeIds})};
}

export function emailRegistration(value,ensure) {
  if (value === undefined) return null;
  ensure(object(value,['region','roleArn','from','to']) && awsIdentity(value) &&
    email(value.from) && email(value.to),'invalid monitoring SES route');
  return {...value,digest:hash(value)};
}

export const defaultAlertRule = Object.freeze({failureSeconds:0,cooldownSeconds:0,noData:'alert',silenceUntil:null,emailEnabled:false});
function validSilence(value) {
  if (value === null) return true;
  if (!matches(value,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/)) return false;
  const until = Date.parse(value);
  return Number.isFinite(until) && until>0 && until <= Date.now()+7*86400000 &&
    new Date(until).toISOString()===(value.length===20 ? value.slice(0,-1)+'.000Z' : value);
}
export function validateAlertRule(value,target) {
  const keys = ['failureThreshold','recoveryThreshold','severity','failureSeconds','cooldownSeconds','noData','silenceUntil','emailEnabled'];
  const bounded = (n,min,max) => Number.isInteger(n) && n >= min && n <= max;
  if (!object(value,keys) || keys.some(key=>!Object.hasOwn(value,key)) ||
      !bounded(value.failureThreshold,1,10) || !bounded(value.recoveryThreshold,1,10) ||
      !bounded(value.failureSeconds,0,1800) || !bounded(value.cooldownSeconds,0,3600) ||
      !['warning','critical'].includes(value.severity) || !['alert','ignore'].includes(value.noData) ||
      typeof value.emailEnabled!=='boolean' || (value.emailEnabled && !target.email) || !validSilence(value.silenceUntil)) {
    throw new TeamError(400,'Choose valid alert thresholds, timing and notification settings.');
  }
  return Object.fromEntries(keys.map(key=>[key,value[key]]));
}
