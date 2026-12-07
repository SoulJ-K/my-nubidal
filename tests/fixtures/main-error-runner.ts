import { app } from 'electron';
import { homedir } from 'node:os';
import path from 'node:path';
const lifecycle = require('../../src/main/app') as typeof import('../../src/main/app');
const startJarvis = lifecycle.startJarvis;

// Only this test entry point throws on purpose; production has no crash hook.
const [directory, mode] = process.argv.slice(2);
if (!directory || !['throw', 'throw-again', 'stuck', 'reject'].includes(mode)) throw new Error('Invalid test arguments');
app.setPath('userData', directory);
const timeout = setTimeout(() => app.exit(2), 20_000);
// Synthetic private-looking text: the diagnostic line must keep none of it.
const privateMessage = `Cannot open "별이의 생일 파티" at ${path.join(homedir(), 'Documents', 'jarvis-private-note.txt')} for 콩이`;

lifecycle.startJarvis = () => startJarvis({
  show: false,
  onReady: async () => {
    if (mode === 'throw-again') app.once('before-quit', () => { throw new Error('SECOND_FAILURE'); });
    // Runs after the product will-quit listener (snapshot) and keeps the app from finishing.
    if (mode === 'stuck') app.on('will-quit', event => event.preventDefault());
    console.log('TEST_READY');
    if (mode === 'reject') {
      // The same failed async notice five times, then one other cause; the pet keeps living.
      for (let i = 0; i < 5; i++) void Promise.reject(Object.assign(new Error('NOTICE_FAILED'), { code: 'NOTICE_FAILED' }));
      void Promise.reject(new Error(privateMessage));
      await new Promise(resolve => setTimeout(resolve, 300));
      console.log('TEST_ALIVE');
      clearTimeout(timeout);
      app.quit();
      return;
    }
    clearTimeout(timeout);
    setTimeout(() => { throw new TypeError(privateMessage); }, 50);
  },
  onFailure: code => console.log(`TEST_FAILURE:${code}`),
});
require('../../src/main/index');
