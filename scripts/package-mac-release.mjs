import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packageMac } from './package-mac.mjs';
import { releaseBundleId, releaseMinimumMacOS, releaseRepository } from './lib/mac-release.mjs';

if (process.argv.length !== 2) throw new Error('USAGE: npm run package:mac:release (no options)');
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('M_CHIP_MAC_REQUIRED');
const root = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const built = packageMac({ distribution: true, signingIdentity: 'adhoc' });
// This allowlist is checked again here before creating anything for upload.
const files = readdirSync(built.payload, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile()).map(entry => path.relative(built.payload, path.join(entry.parentPath, entry.name)));
if (files.some(file => !(file === 'launch.cjs' || file === 'package.json' || file.startsWith('dist/src/') || file === 'dist/native/jarvis-dock-snack.node' || ['scripts/update-mac.cjs', 'scripts/lib/mac-update.cjs'].includes(file))
  || /\.(sqlite3?|db|env|log)$/.test(file))) throw new Error('UNEXPECTED_RELEASE_PAYLOAD');
const review = mkdtempSync(path.join(root, 'out/mac-release-'));
const assetBase = `nubidal-${pkg.version}-macos-arm64`;
const stage = path.join(review, assetBase);
mkdirSync(stage);
execFileSync('/usr/bin/ditto', [built.bundle, path.join(stage, '누비달.app')]);
copyFileSync(path.join(root, 'scripts/install-mac.command'), path.join(stage, 'install-mac.command'));
copyFileSync(path.join(root, 'scripts/update-mac.command'), path.join(stage, '업데이트.command'));
copyFileSync(path.join(root, 'INSTALL.md'), path.join(stage, 'INSTALL.md'));
const archiveName = `${assetBase}.zip`;
const archive = path.join(review, archiveName);
execFileSync('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', stage, archive]);
const sha256 = createHash('sha256').update(readFileSync(archive)).digest('hex');
writeFileSync(path.join(review, 'SHA256SUMS.txt'), `${sha256}  ${archiveName}\n`, { flag: 'wx' });
const baseCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const manifest = {
  product: 'My Nubidal', version: pkg.version, platform: 'darwin', architecture: 'arm64', minimumMacOS: releaseMinimumMacOS,
  bundleIdentifier: releaseBundleId, repository: releaseRepository, asset: archiveName, sha256,
  tag: `v${pkg.version}`,
  signing: 'ad-hoc', notarized: false, dataDirectory: '~/Library/Application Support/Nubidal/data',
  baseCommit, sourceHasLocalChanges: execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim().length > 0,
  payloadFiles: files.length, published: false,
};
writeFileSync(path.join(review, 'release.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ directory: review, archive, manifest }, null, 2));
console.log('LOCAL REVIEW ONLY: no upload, installation, app activation, or app launch performed.');
