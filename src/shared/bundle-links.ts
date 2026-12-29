import { appLinkName, readAppLink } from './app-link.ts';
import { normalizePageUrl, type PageTarget } from './page-link.ts';

export const BUNDLE_LINK_LIMIT = 8;
export type BundleLink = { kind: 'web'; url: string } | { kind: 'app'; stored: string };
export type LinkSnapshot = { bundle: string | null; url: string | null; appLink: string | null };
export type BundleDetails = {
  ok: true; title: string; repeated: boolean; autoOpen?: boolean; revision: string; limit: number;
  links: { kind: BundleLink['kind']; label: string }[];
};
export type BundleFailure = { ok: false; message: string; cancelled?: true; invalidUrl?: true };
export type BundleReply = BundleFailure | { ok: true; message: string; details: BundleDetails };

export interface BundlePanelAPI {
  read(target: PageTarget): Promise<BundleDetails | BundleFailure>;
  addWeb(target: PageTarget, revision: string, url: string): Promise<BundleReply>;
  setAutoOpen(target: PageTarget, revision: string, enabled: boolean): Promise<BundleReply>;
  chooseApp(target: PageTarget, revision: string, replace?: number): Promise<BundleReply>;
  remove(target: PageTarget, revision: string, index: number): Promise<BundleReply>;
  open(target: PageTarget): Promise<{ ok: boolean; message: string }>;
}

export function bundleLinkLabel(link: BundleLink): string {
  return link.kind === 'web' ? link.url : appLinkName(readAppLink(link.stored)?.path)!;
}

export function readLinkBundle(stored: string): BundleLink[] {
  if (typeof stored !== 'string' || stored.length > BUNDLE_LINK_LIMIT * 50040) throw new Error('LINK_BUNDLE_INVALID');
  const parsed: unknown = JSON.parse(stored);
  // The draft array format remains readable. New edits carry a unique revision so
  // an edit followed by a reversal cannot revive an outstanding confirmation.
  const data = parsed && typeof parsed === 'object' && 'version' in parsed && 'links' in parsed &&
    typeof parsed.version === 'string' && /^[a-f0-9-]{36}$/.test(parsed.version) ? parsed.links : parsed;
  if (!Array.isArray(data) || !data.length || data.length > BUNDLE_LINK_LIMIT) throw new Error('LINK_BUNDLE_INVALID');
  const keys = new Set<string>();
  for (const link of data) {
    const app = link?.kind === 'app' ? readAppLink(link.stored) : null;
    const url = link?.kind === 'web' ? normalizePageUrl(link.url) : null;
    const key = app ? `app:${app.path}` : url && url === link.url ? `web:${url}` : null;
    if (!key || keys.has(key)) throw new Error('LINK_BUNDLE_INVALID');
    keys.add(key);
  }
  return data;
}

export function linksFromSnapshot({ bundle, url, appLink }: LinkSnapshot): BundleLink[] {
  if (bundle !== null) return readLinkBundle(bundle);
  const links: BundleLink[] = [];
  if (url) links.push({ kind: 'web', url });
  if (appLink && readAppLink(appLink)) links.push({ kind: 'app', stored: appLink });
  return links;
}
