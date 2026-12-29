export type PageTarget = { kind: 'alarm' | 'reminder' | 'task'; id: string };
export type PageReply = { ok: boolean; message: string; invalidUrl?: true };
export type PageDetails = { ok: true; title: string; repeated: boolean; autoOpen?: boolean; url: string | null } |
  { ok: false; message: string };
export interface PagePanelAPI {
  read(target: PageTarget): Promise<PageDetails>;
  save(target: PageTarget, url: string | null, autoOpen?: boolean): Promise<PageReply>;
  open(target: PageTarget): Promise<PageReply>;
}

export const maxPageUrlLength = 2048;

/** Require an explicit web address and hand the browser only its parsed form. */
export function normalizePageUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > maxPageUrlLength) return null;
  const text = value.trim();
  if (!/^https?:\/\/[^/?#]/i.test(text) || /[\s\x00-\x1f\x7f\\]/u.test(text)) return null;
  const authority = text.slice(text.indexOf('//') + 2).split(/[/?#]/, 1)[0];
  if (authority.includes('@')) return null;
  try {
    const url = new URL(text);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname &&
      url.href.length <= maxPageUrlLength ? url.href : null;
  } catch { return null; }
}
