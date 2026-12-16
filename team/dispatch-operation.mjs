import { readFile } from 'node:fs/promises';
import { openDatabase,setting } from './runtime.mjs';
import { dropletActionToken,executeApproved,executorBinding } from './operation-executor.mjs';
import { validOperationGrants } from './target-registry.mjs';

const id = process.argv[2];
let pool, stage = 'arguments';
try {
  if (process.argv.length !== 3 || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)) throw new Error();
  stage = 'executor configuration';
  const registry = JSON.parse(await setting('OPSDECK_TARGET_REGISTRY'));
  const grants = registry?.operationGrants ?? [];
  if (!validOperationGrants(grants)) throw new Error();
  const binding = executorBinding(JSON.parse(await readFile(process.env.OPSDECK_EXECUTOR_BINDING_FILE,'utf8')));
  // Reject local credential problems before the request is claimed and can become uncertain.
  if (binding.provider === 'digitalocean') await dropletActionToken(binding.tokenFile);
  pool = await openDatabase();
  stage = 'dispatch';
  const receipt = await executeApproved(pool,id,grants,binding);
  console.log(JSON.stringify({status:'submitted',reference:receipt}));
} catch {
  console.error(stage === 'arguments' ? 'Usage: node team/dispatch-operation.mjs REQUEST_UUID' :
    stage === 'executor configuration' ? 'Dispatch not attempted. Check the target registry, executor binding and credentials.' :
      'Dispatch incomplete. Check operation status and executor configuration.');
  process.exitCode = 1;
} finally { await pool?.end(); }
