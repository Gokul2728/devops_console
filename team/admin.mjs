import { openDatabase, openVault } from './runtime.mjs';
import { migrate, rekey } from './store.mjs';

const pool = await openDatabase();
try {
  if (process.argv[2] === 'migrate') {
    await migrate(pool,process.env.OPSDECK_WORKSPACE_NAME?.trim() || 'OpsDeck');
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
