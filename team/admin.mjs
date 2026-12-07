import { openDatabase, openVault } from './runtime.mjs';
import { databaseReadiness, migrate, rekey } from './store.mjs';

const task = process.argv[2];
let pool;
try {
  pool = await openDatabase();
  if (task === 'check-db') {
    const status = await databaseReadiness(pool);
    process.stdout.write(JSON.stringify(status) + '\n');
    if (!status.ready) process.exitCode = 1;
  } else if (task === 'migrate' || task === 'migrate-staging') {
    await migrate(pool,process.env.OPSDECK_WORKSPACE_NAME?.trim() || 'OpsDeck', { stagingGrants:task === 'migrate-staging' });
    process.stdout.write('OpsDeck team database is ready.\n');
  } else if (task === 'rekey') {
    const count = await rekey(pool,await openVault());
    process.stdout.write('Connections re-encrypted: ' + count + '\n');
  } else {
    throw new Error('Unrecognized administration command.');
  }
} catch {
  if (task === 'check-db') {
    process.stdout.write(JSON.stringify({ready:false,error:'database_check_failed'}) + '\n');
  } else {
    process.stderr.write('Database task failed. Check the database and secret configuration.\n');
  }
  process.exitCode = 1;
} finally {
  await pool?.end();
}
