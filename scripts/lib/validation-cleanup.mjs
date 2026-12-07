import * as fs from 'node:fs';
import path from 'node:path';

// Only register the fresh synthetic run created by this invocation. Never scan
// previous runs, actual backups or the enclosing .local directory.
export function registerValidationCleanup(projectRoot, run) {
  const parent = fs.realpathSync(path.join(projectRoot, '.local'));
  const directory = path.resolve(run);
  const original = fs.lstatSync(directory);
  if (path.dirname(directory) !== parent || original.isSymbolicLink() ||
      !original.isDirectory() || fs.realpathSync(directory) !== directory ||
      !/^(manual-backup-validation-|backup-helper-validation-|backup-validation-)[A-Za-z0-9]+$/.test(path.basename(directory))) {
    throw new Error('Refusing cleanup outside a synthetic validation run');
  }
  process.once('exit', (exitCode) => {
    try {
      const current = fs.lstatSync(directory);
      if (current.isSymbolicLink() || current.ino !== original.ino || current.dev !== original.dev ||
          fs.realpathSync(directory) !== directory) throw new Error('Validation directory changed');
      const removed = [];
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        // Root files are evidence: logs, results, inventories and screenshots.
        // rmSync unlinks symlinks without following their external targets.
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        fs.rmSync(path.join(directory, entry.name), { recursive: true, force: false });
        removed.push(entry.name);
      }
      fs.writeFileSync(path.join(directory, 'cleanup.result.json'), JSON.stringify({
        exitCode, cleaned: true, removed, finishedAt: new Date().toISOString(),
      }, null, 2), { flag: 'wx' });
      console.log('시험 사본 자동 정리 완료. 결과 기록·화면 캡처 보존: ' + directory);
    } catch {
      console.error('시험 사본 자동 정리를 완료하지 못했습니다. 남은 폴더를 확인하세요: ' + directory);
      process.exitCode = exitCode || 1;
    }
  });
}
