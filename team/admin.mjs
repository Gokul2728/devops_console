import { openDatabase, openVault } from './runtime.mjs';
import { migrate, rekey } from './store.mjs';

const pool = await openDatabase();
try {
  const task = process.argv[2];
  if (task === 'migrate' || task === 'migrate-staging') {
    await migrate(pool,process.env.OPSDECK_WORKSPACE_NAME?.trim() || 'OpsDeck', { stagingGrants:task === 'migrate-staging' });
    process.stdout.write('OpsDeck team database is ready.\n');
  } else if (process.argv[2] === 'rekey') {
    const count = await rekey(pool,await openVault());
    process.stdout.write('Connections re-encrypted: ' + count + '\n');
  } else {
    throw new Error('Unrecognized administration command.');
  }
} catch {
  process.stderr.write('Database task failed. Check the database and secret configuration.\n');
  process.exitCode = 1;
} finally {
  await pool.end();
}
