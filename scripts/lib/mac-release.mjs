// Public trial identity and data are independent of the author's installed pet.
export const releaseBundleId = 'io.github.soulj-k.nubidal';
export const releaseMinimumMacOS = '26.0';
export const releaseRepository = 'SoulJ-K/my-nubidal';

export function releaseLauncher(main) {
  if (main !== 'dist/src/main/index.js') throw new Error('UNEXPECTED_RELEASE_ENTRY');
  return `const { app } = require('electron');
const path = require('node:path');
// Resolve on the recipient's Mac; no build-machine path or existing pet is bundled.
const directory = path.join(app.getPath('appData'), 'Nubidal', 'data');
app.setPath('userData', directory);
app.setPath('sessionData', directory);
process.env.JARVIS_PET_USERDATA = directory;
require('./${main}');
`;
}
