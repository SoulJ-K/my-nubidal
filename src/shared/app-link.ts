import type { PageTarget } from './page-link';

export type AppLinkReply = { ok: boolean; message: string; cancelled?: true };
export interface AppPanelAPI {
  available: boolean;
  choose(target: PageTarget): Promise<AppLinkReply>;
  remove(target: PageTarget): Promise<AppLinkReply>;
  open(target: PageTarget): Promise<AppLinkReply>;
}

export function appLinkName(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 4096 || /[\x00-\x1f\x7f]/u.test(value) || !value.startsWith('/')) return;
  const parts = value.slice(1).split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) return;
  const filename = parts.at(-1)!;
  if (/\.app$/i.test(filename) && filename.slice(0, -4).trim()) return filename.slice(0, -4);
}

export interface InstalledApp {
  path: string;
  bundleId: string;
  /** Verified Apple/developer identity, or a digest of the exact bundle contents. */
  signer: string;
}

export type StoredAppLink = { path: string; identity: InstalledApp | null };
const bundleIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9.-]{0,254}$/;
const signerPattern = /^(apple|team:[A-Z0-9]{10}|sha256:[a-f0-9]{64})$/;
export const validAppBundleId = (value: unknown): value is string =>
  typeof value === 'string' && bundleIdPattern.test(value);

/** Path-only records stay visible for replacement or removal. Opening requires a fingerprint or a signer. */
export function readAppLink(stored: unknown): StoredAppLink | null {
  if (typeof stored !== 'string' || stored.length > 25000) return null;
  if (appLinkName(stored)) return { path: stored, identity: null };
  try {
    const data = JSON.parse(stored);
    if (!data || !appLinkName(data.path)) return null;
    const { path, bundleId, signer, version } = data;
    return { path, identity: validAppBundleId(bundleId) && typeof signer === 'string' && signerPattern.test(signer) &&
      typeof version === 'string' && /^[a-f0-9-]{36}$/.test(version) ? { path, bundleId, signer } : null };
  } catch { return null; }
}

export function sameInstalledApp(left: InstalledApp, right: InstalledApp): boolean {
  return left.path === right.path && left.bundleId === right.bundleId && left.signer === right.signer;
}
