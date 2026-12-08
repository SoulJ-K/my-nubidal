import { spawnSync } from 'node:child_process';
if (process.argv.length !== 2) throw new Error('USAGE: npm run test:mac-update');
const result = spawnSync(process.execPath, ['--test', '--test-concurrency=1', 'tests/mac-update.test.cjs'], { stdio: 'inherit', timeout: 120000 });
process.exitCode = result.error || result.signal ? 1 : (result.status ?? 1);
