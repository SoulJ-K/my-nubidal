import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface GoogleDesktopClient { id: string; secret?: string }
export const googleCalendarScopes = [
  'openid', 'email',
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/calendar.events.owned',
];

export function parseGoogleDesktopClient(value: unknown): GoogleDesktopClient | null {
  const installed = (value as { installed?: Record<string, unknown> } | null)?.installed;
  if (typeof installed?.client_id !== 'string' || !/^[\w-]+\.apps\.googleusercontent\.com$/.test(installed.client_id)) return null;
  if (installed.client_secret !== undefined && (typeof installed.client_secret !== 'string' || !installed.client_secret)) return null;
  return { id: installed.client_id, ...(installed.client_secret ? { secret: installed.client_secret as string } : {}) };
}

const callbackPath = '/oauth2callback';
export function googleAuthorizationUrl(client: GoogleDesktopClient, redirect: string, verifier: string, state: string): string {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: client.id, redirect_uri: redirect, state, response_type: 'code', access_type: 'offline',
    scope: googleCalendarScopes.join(' '), prompt: 'consent select_account',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  }).toString();
  return url.href;
}

export function readGoogleCallback(input: string, redirect: string, state: string): string | false | null {
  if (!input.startsWith('/') || input.startsWith('//')) return null;
  const base = new URL(redirect), url = new URL(input, base);
  if (url.origin !== base.origin || url.pathname !== callbackPath || url.searchParams.getAll('state').length !== 1 || url.searchParams.get('state') !== state) return null;
  if (url.searchParams.has('error')) return false;
  const codes = url.searchParams.getAll('code');
  return codes.length === 1 && codes[0] && codes[0].length < 4096 ? codes[0] : null;
}

export interface GoogleAuthorizationCode { code: string; verifier: string; redirect: string }
export type GoogleAuthorize = (client: GoogleDesktopClient, signal: AbortSignal) => Promise<GoogleAuthorizationCode>;

export function googleLoopbackAuthorization(openBrowser: (url: string) => Promise<void>): GoogleAuthorize {
  return (client, userSignal) => {
    const signal = AbortSignal.any([userSignal, AbortSignal.timeout(180_000)]);
    const state = randomBytes(32).toString('base64url'), verifier = randomBytes(48).toString('base64url');
    return new Promise((resolve, reject) => {
      let redirect: string | undefined, ended = false;
      const server = createServer({ requestTimeout: 10_000, headersTimeout: 10_000 }, (request, response) => {
        const callback = redirect && request.method === 'GET' ? readGoogleCallback(request.url ?? '', redirect, state) : null;
        if (callback === null || ended || request.headers.host !== new URL(redirect!).host) {
          response.writeHead(404, { Connection: 'close' }).end();
          return;
        }
        response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer', Connection: 'close' });
        response.once('finish', () => finish(callback ? { code: callback, verifier, redirect: redirect! } : undefined));
        response.end('누비달로 돌아가 주세요.');
      });
      const abort = () => finish();
      function finish(result?: GoogleAuthorizationCode) {
        if (ended) return;
        ended = true;
        signal.removeEventListener('abort', abort);
        server.close();
        if (!result) server.closeAllConnections();
        if (result) resolve(result);
        else reject(new Error('GOOGLE_AUTHORIZATION_INCOMPLETE'));
      }
      if (signal.aborted) { finish(); return; }
      signal.addEventListener('abort', abort, { once: true });
      server.on('error', abort);
      server.listen(0, '127.0.0.1', () => {
        if (ended) { server.close(); return; }
        redirect = `http://127.0.0.1:${(server.address() as AddressInfo).port}${callbackPath}`;
        void openBrowser(googleAuthorizationUrl(client, redirect, verifier, state)).catch(abort);
      });
    });
  };
}
