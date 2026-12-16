import { readFile } from 'node:fs/promises';
import { openDatabase,setting } from './runtime.mjs';
import { workflowPolicy } from './target-registry.mjs';
import { executeWorkflowOperation,workflowExecutorBinding } from './workflow-executor.mjs';

const id = process.argv[2];
let pool, stage = 'arguments';
try {
  if (process.argv.length !== 3 || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)) throw new Error();
  stage = 'executor configuration';
  const policy = workflowPolicy(await setting('OPSDECK_TARGET_REGISTRY'));
  const binding = await workflowExecutorBinding(JSON.parse(await readFile(process.env.OPSDECK_WORKFLOW_EXECUTOR_BINDING_FILE,'utf8')));
  pool = await openDatabase();
  stage = 'dispatch';
  const outcome = await executeWorkflowOperation(pool,id,policy,binding);
  console.log(JSON.stringify(outcome));
  if (outcome.status !== 'submitted') process.exitCode = 1;
} catch (error) {
  if (error?.outcome) console.log(JSON.stringify({ ...error.outcome,recorded:false }));
  console.error(stage === 'arguments' ? 'Usage: node team/dispatch-workflow.mjs REQUEST_UUID' :
    stage === 'executor configuration' ? 'Dispatch not attempted. Check the target registry, executor binding and GitHub App key.' :
      error?.outcome ? 'The GitHub outcome above was not recorded. Record it with the request before any retry.' :
        'Dispatch not attempted. The request must be approved, unexpired and still permitted by current access and policy.');
  process.exitCode = 1;
} finally { await pool?.end(); }
