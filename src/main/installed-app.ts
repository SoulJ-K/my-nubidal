import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, lstatSync } from 'node:fs';
import { access, lstat, open, readdir, readlink, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { appLinkName, validAppBundleId, type InstalledApp } from '../shared/app-link';

const run = promisify(execFile);
const signatureOptions = { timeout: 8000, maxBuffer: 128 * 1024, killSignal: 'SIGKILL', env: { ...process.env, LC_ALL: 'C' } } as const;

async function verifiedSigner(bundle: string, bundleId: string): Promise<string | null> {
  function field(output: string, name: string): string | undefined {
    return output.split(/\r?\n/).find(line => line.startsWith(name + '='))?.slice(name.length + 1);
  }
  try {
    const { stderr } = await run('/usr/bin/codesign', ['--display', '--verbose=4', bundle], signatureOptions);
    if (field(stderr, 'Identifier') !== bundleId || field(stderr, 'Signature') === 'adhoc') return null;
    const team = field(stderr, 'TeamIdentifier');
    const requirements = [
      ...(team && /^[A-Z0-9]{10}$/.test(team)
        ? [{ signer: `team:${team}`, rule: `anchor apple generic and certificate leaf[subject.OU] = "${team}"` }]
        : []),
      { signer: 'apple', rule: 'anchor apple' },
    ];
    for (const { signer, rule } of requirements) {
      try {
        await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R',
          `=${rule} and identifier "${bundleId}"`, bundle], signatureOptions);
        return signer;
      } catch { /* A displayed identifier is insufficient without a valid matching signature. */ }
    }
  } catch { /* Unsigned bundles and local signatures have no verified publisher. */ }
  return null;
}

async function bundleDigest(bundle: string): Promise<string> {
  const hash = createHash('sha256');
  const signal = AbortSignal.timeout(8000);
  async function visit(relative: string) {
    signal.throwIfAborted();
    const file = path.join(bundle, relative);
    const entry = await lstat(file);
    if (entry.isDirectory()) {
      hash.update(JSON.stringify(['directory', relative]) + '\n');
      for (const name of (await readdir(file)).sort()) await visit(path.join(relative, name));
    } else if (entry.isFile()) {
      hash.update(JSON.stringify(['file', relative, entry.mode & 0o111, entry.size]) + '\n');
      const data = createHash('sha256');
      const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const opened = await handle.stat();
        if (!opened.isFile() || opened.ino !== entry.ino || opened.dev !== entry.dev) throw new Error('APP_FILE_CHANGED');
        for await (const chunk of handle.createReadStream({ signal, autoClose: false })) data.update(chunk);
        const after = await handle.stat();
        if (after.ctimeMs !== opened.ctimeMs || after.mtimeMs !== opened.mtimeMs) throw new Error('APP_FILE_CHANGED');
      } finally { await handle.close(); }
      hash.update(data.digest());
    } else if (entry.isSymbolicLink() && (await realpath(file)).startsWith(bundle + path.sep)) {
      hash.update(JSON.stringify(['symlink', relative, await readlink(file)]) + '\n');
    } else throw new Error('INVALID_APP_BUNDLE_ENTRY');
  }
  await visit('');
  return `sha256:${hash.digest('hex')}`;
}

export interface InspectedApp extends InstalledApp { stillAtPath(): boolean }

/** Inspect an app bundle without executing any code from it. */
export async function resolveInstalledApp(selection: string): Promise<InspectedApp | null> {
  if (!appLinkName(selection)) return null;
  try {
    const bundle = await realpath(selection);
    const original = await lstat(bundle, { bigint: true });
    if (!appLinkName(bundle) || !original.isDirectory()) return null;
    const plist = path.join(bundle, 'Contents/Info.plist');
    if (await realpath(plist) !== plist || !(await stat(plist)).isFile()) return null;
    const { stdout } = await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', plist],
      { timeout: 2000, maxBuffer: 1024 * 1024, killSignal: 'SIGKILL' });
    const info = JSON.parse(stdout);
    const executable = info?.CFBundleExecutable, bundleId = info?.CFBundleIdentifier;
    if (info?.CFBundlePackageType !== 'APPL' || !validAppBundleId(bundleId) || typeof executable !== 'string' ||
        !executable || executable === '.' || executable === '..' || /[\/\x00-\x1f\x7f]/u.test(executable)) return null;
    const binary = await realpath(path.join(bundle, 'Contents/MacOS', executable));
    if (!binary.startsWith(bundle + path.sep) || !(await stat(binary)).isFile()) return null;
    await access(binary, constants.X_OK);
    const criticalFiles = [[bundle, original], [plist, await lstat(plist, { bigint: true })],
      [binary, await lstat(binary, { bigint: true })]] as const;
    const signer = await verifiedSigner(bundle, bundleId) ?? await bundleDigest(bundle);
    const stillAtPath = () => {
      try {
        return criticalFiles.every(([file, before]) => {
          const current = lstatSync(file, { bigint: true });
          return current.dev === before.dev && current.ino === before.ino && current.ctimeNs === before.ctimeNs;
        });
      } catch { return false; }
    };
    return stillAtPath() ? { path: bundle, bundleId, signer, stillAtPath } : null;
  } catch { return null; }
}
