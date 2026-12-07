import path from 'node:path';

// Keep development profiles at their established location across product renames.
export const DEV_USERDATA_NAME = 'Jarvis Pet Dev';
/** A launcher that chose the data folder itself (installed pet, preview, validation) sets this to that folder. */
export const USERDATA_ENV = 'JARVIS_PET_USERDATA';

export interface UserDataApp {
  getName(): string;
  getPath(name: 'appData' | 'userData'): string;
  setPath(name: 'userData' | 'sessionData', value: string): void;
}

/**
 * A folder chosen before this runs always wins: either marked by a launcher (USERDATA_ENV) or simply set with
 * app.setPath, which leaves userData different from Electron's default `<appData>/<package name>` (test runners do this).
 * Only a run where nobody chose anything gets the development folder. Returns the folder it set, or null.
 */
export function applyDefaultUserData(app: UserDataApp, env: NodeJS.ProcessEnv = process.env): string | null {
  if (env[USERDATA_ENV]) return null;
  if (app.getPath('userData') !== path.join(app.getPath('appData'), app.getName())) return null;
  const directory = path.join(app.getPath('appData'), DEV_USERDATA_NAME);
  app.setPath('userData', directory);
  app.setPath('sessionData', directory);
  return directory;
}
