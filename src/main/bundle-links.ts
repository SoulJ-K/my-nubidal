import { readAppLink, sameInstalledApp } from '../shared/app-link';
import { bundleLinkLabel, type BundleLink, type BundleDetails, type BundleReply } from '../shared/bundle-links';
import { normalizePageUrl } from '../shared/page-link';
import type { resolveInstalledApp } from './installed-app';

export async function openBundleLinks(links: readonly BundleLink[], stillCurrent: () => boolean, actions: {
  resolveApp: typeof resolveInstalledApp;
  openApp(path: string): Promise<string>;
  openWeb(url: string): Promise<void>;
}) {
  if (!links.length) return { ok: false, message: '연결된 앱이나 웹페이지가 없어요.' };
  const failed: string[] = [];
  let requested = 0;
  for (const link of links) {
    if (!stillCurrent()) break;
    try {
      if (link.kind === 'web') {
        const url = normalizePageUrl(link.url);
        if (!url) throw new Error('INVALID_WEB_LINK');
        await actions.openWeb(url);
      } else {
        const app = readAppLink(link.stored);
        const resolved = app?.identity && await actions.resolveApp(app.path);
        if (!stillCurrent()) break;
        if (!app?.identity) {
          failed.push(`${bundleLinkLabel(link)} (앱을 다시 선택해 주세요)`);
          continue;
        }
        if (!resolved || !sameInstalledApp(app.identity, resolved) || !resolved.stillAtPath() || await actions.openApp(resolved.path))
          throw new Error('APP_OPEN_FAILED');
      }
      requested++;
    } catch {
      failed.push(bundleLinkLabel(link));
    }
  }
  const skipped = links.length - requested - failed.length;
  const message = [
    `${links.length}개 중 ${requested}개 열기를 요청했어요.`,
    failed.length ? `열지 못한 대상 · ${failed.join(', ')}.` : '',
    skipped ? '목록이나 입력창 상태가 바뀌어 나머지 열기를 중단했어요.' : '',
  ].filter(Boolean).join(' ');
  return { ok: requested === links.length, message };
}


export async function removeBundleLink(current: { links: readonly BundleLink[]; details: BundleDetails }, index: unknown,
  confirmRepeat: (label: string) => Promise<boolean>, unchanged: () => boolean, commit: (index: number) => BundleReply): Promise<BundleReply> {
  const link = typeof index === 'number' && Number.isInteger(index) ? current.links[index] : undefined;
  const stale = { ok: false as const, message: '연결 목록이나 입력창 상태가 바뀌었어요. 다시 확인해 주세요.' };
  if (typeof index !== 'number' || !link) return stale;
  if (current.details.repeated && link.kind === 'app') {
    const confirmed = await confirmRepeat(bundleLinkLabel(link));
    if (!unchanged()) return stale;
    if (!confirmed) return { ok: false, cancelled: true, message: '' };
  }
  return commit(index);
}
