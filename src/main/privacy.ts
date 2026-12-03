import { dialog, ipcMain, Session, BaseWindow, WebContents } from 'electron';
import { ElectronBlocker } from '@ghostery/adblocker-electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { cleanNavigation, isGoogleClickLink, leavesSite, sameSite } from './links';

const PAGE_PRELOAD = path.join(__dirname, '../preload/page-preload.js');

/** Permissions granted silently. Everything else is denied or asked for. */
const ALWAYS_ALLOW = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock']);
/** Permissions the user is asked about. A yes lasts only as long as the workspace's memory. */
const ASK = new Map<string, string>([
  ['media', 'use your camera and/or microphone'],
  ['geolocation', 'know your location'],
  ['display-capture', 'see your screen'],
]);

let blocker: ElectronBlocker | null = null;
const blockedCounts = new Map<number, number>();
const configured = new WeakSet<Session>();
const granted = new WeakMap<Session, Set<string>>();
let leavesSiteIpc = false;

/**
 * Load the Ghostery ads-and-tracking filter lists. The compiled engine is cached
 * on disk (it contains filter rules only, nothing about you). Pages load
 * unfiltered for the second or two before it is ready on first launch.
 */
export async function initBlocker(cacheDir: string): Promise<void> {
  try {
    blocker = await ElectronBlocker.fromPrebuiltAdsAndTracking(fetch, {
      path: path.join(cacheDir, 'blocker-engine.bin'),
      read: fs.readFile,
      write: fs.writeFile,
    });
  } catch (err) {
    console.warn('[webscape] tracker blocker failed to load:', err);
  }
}

export function blockedCount(webContentsId: number): number {
  return blockedCounts.get(webContentsId) ?? 0;
}

export function forgetBlockedCount(webContentsId: number): void {
  blockedCounts.delete(webContentsId);
}

/** Make a Chrome-looking user agent: drop the "Electron/x" and app tokens that break sign-in pages and aid fingerprinting. */
export function cleanUserAgent(ua: string): string {
  // Electron also appends "<app name>/<version>"; drop any token for this app.
  return ua.replace(/ Electron\/\S+/, '').replace(/ webscape[\w -]*\/[\d.]+/gi, '');
}

/**
 * Google's sign-in refuses a Chromium that claims to be Chrome (or Firefox) but
 * isn't: "This browser or app may not be secure". It does let Electron in when
 * Electron says what it is. So on Google's sign-in host only, tabs send
 * Electron's own, unedited user agent; every other site sees the cleaned one.
 */
const SIGN_IN_HOSTS = new Set(['accounts.google.com']);
let electronUserAgent = '';

export function isSignInHost(url: string): boolean {
  try {
    return SIGN_IN_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** Remember Electron's own user agent, before cleanUserAgent edits it. */
export function setSignInUserAgent(ua: string): void {
  electronUserAgent = ua;
}

export function signInUserAgent(): string {
  return electronUserAgent;
}

/**
 * Make a tab's scripts see the same identity its requests carry: Electron's own
 * while it shows a Google sign-in page, the normal one everywhere else.
 */
export function matchSignInIdentity(wc: WebContents): void {
  const normal = wc.getUserAgent();
  const wanted = (url: string) => (isSignInHost(url) && signInUserAgent() ? signInUserAgent() : normal);
  // Changing it mid-redirect aborts the navigation (and can crash Electron), so
  // it is only changed as a navigation starts...
  wc.on('did-start-navigation', (d) => {
    if (!d.isMainFrame || d.isSameDocument) return;
    const ua = wanted(d.url);
    if (wc.getUserAgent() !== ua) wc.setUserAgent(ua);
  });
  // ...and a page reached by redirect (gmail.com → sign-in) is loaded again
  // once it arrives, so its scripts see the same identity.
  wc.on('did-navigate', (_e, url) => {
    const ua = wanted(url);
    if (wc.getUserAgent() === ua) return;
    wc.setUserAgent(ua);
    if (isSignInHost(url)) wc.reload();
  });
}

/**
 * Harden a tab's in-memory session. Called once per session; popups that share
 * their opener's session reuse it.
 */
export function setupSession(ses: Session, getWindow: () => BaseWindow | null, onBlocked: (webContentsId: number) => void): void {
  if (configured.has(ses)) return;
  configured.add(ses);
  if (!leavesSiteIpc) {
    // Asked by page-preload.ts when a link is clicked; it can't load tldts itself (sandboxed).
    leavesSiteIpc = true;
    ipcMain.on('page:leaves-site', (e, from: unknown, href: unknown) => {
      e.returnValue = typeof from === 'string' && typeof href === 'string' && leavesSite(from, href);
    });
  }
  granted.set(ses, new Set());

  // The spell checker downloads dictionaries from Google; keep it off.
  ses.setSpellCheckerEnabled(false);

  ses.setPermissionCheckHandler((_wc, permission, origin) => {
    return ALWAYS_ALLOW.has(permission) || granted.get(ses)!.has(`${origin}|${permission}`);
  });

  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (ALWAYS_ALLOW.has(permission)) return callback(true);
    const what = ASK.get(permission);
    if (!what || !wc) return callback(false);
    let origin: string;
    try {
      origin = new URL(details.requestingUrl).origin;
    } catch {
      return callback(false);
    }
    const key = `${origin}|${permission}`;
    if (granted.get(ses)!.has(key)) return callback(true);
    const win = getWindow();
    const opts = {
      type: 'question' as const,
      buttons: ['Block', 'Allow'],
      defaultId: 0,
      cancelId: 0,
      message: `${new URL(origin).host} wants to ${what}.`,
      detail: 'If you allow it, the permission is forgotten when this tab and any others sharing its memory are closed.',
    };
    (win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts)).then(({ response }) => {
      const ok = response === 1;
      if (ok) granted.get(ses)!.add(key);
      callback(ok);
    });
  });

  // Link cleaning, then network-level tracker blocking (no browser extension involved).
  ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    // A page load (never a form post): skip redirect wrappers and, when leaving
    // for another site, drop tracking tags. The original URL is never requested.
    // Server redirects come through here again, so ad-click chains are cleaned too.
    if (details.resourceType === 'mainFrame' && details.method === 'GET') {
      const wc = details.webContents;
      const from = wc && !wc.isDestroyed() ? wc.getURL() : '';
      const clean = cleanNavigation(from, details.url);
      if (clean !== details.url) return callback({ redirectURL: clean });
    }
    if (!blocker) return callback({});
    blocker.onBeforeRequest(details, (response) => {
      if ((response.cancel || response.redirectURL) && details.webContentsId !== undefined) {
        blockedCounts.set(details.webContentsId, blockedCount(details.webContentsId) + 1);
        onBlocked(details.webContentsId);
      }
      callback(response);
    });
  });

  // Global Privacy Control + Do Not Track on every request.
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = details.requestHeaders;
    // Click beacons (<a ping>, "hyperlink auditing"): how search engines log
    // which result you clicked.
    if ('Ping-To' in headers || 'Ping-From' in headers) return callback({ cancel: true });
    headers['Sec-GPC'] = '1';
    headers['DNT'] = '1';
    if (details.resourceType === 'mainFrame') {
      // Arriving from another site: don't say where from. (Link clicks also clear
      // document.referrer; see page-preload.ts.)
      if (headers['Referer'] && !sameSite(headers['Referer'], details.url)) delete headers['Referer'];
      // Google's result and ad click links (/goto, /aclk) can't be unwrapped, so follow them without
      // Google's cookies: the click isn't tied to your account.
      if (isGoogleClickLink(details.url)) delete headers['Cookie'];
    }
    if (isSignInHost(details.url)) {
      headers['User-Agent'] = signInUserAgent();
    } else if (headers['User-Agent']?.includes(' Electron/')) {
      // Leaving a sign-in page: the tab's identity switches back a moment after
      // the first request goes out, so restore it here too.
      headers['User-Agent'] = ses.getUserAgent();
    }
    callback({ requestHeaders: headers });
  });

  // ...and don't let a Google result link set cookies either.
  ses.webRequest.onHeadersReceived((details, callback) => {
    if (details.resourceType !== 'mainFrame' || !isGoogleClickLink(details.url) || !details.responseHeaders) return callback({});
    const responseHeaders = Object.fromEntries(Object.entries(details.responseHeaders).filter(([k]) => k.toLowerCase() !== 'set-cookie'));
    callback({ responseHeaders });
  });

  // Login-form detection and password autofill, running in an isolated world.
  ses.registerPreloadScript({ type: 'frame', id: 'webscape-page', filePath: PAGE_PRELOAD });
}

/**
 * Lock down a throwaway session used to render a page nobody sees (the
 * JavaScript reading pass for Answers). Stricter than a tab: every permission is
 * refused without asking, downloads are cancelled, trackers are blocked, and
 * nothing is loaded except the page's own scripts, styles and data (images,
 * media and fonts are refused).
 */
export function hardenReaderSession(ses: Session): void {
  ses.setSpellCheckerEnabled(false);
  ses.setPermissionCheckHandler(() => false);
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.on('will-download', (event) => event.preventDefault());
  const SKIP = new Set(['image', 'media', 'font', 'object', 'ping', 'cspReport']);
  ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    if (!/^https?:/i.test(details.url) && !details.url.startsWith('data:')) return callback({ cancel: true });
    if (SKIP.has(details.resourceType)) return callback({ cancel: true });
    if (!blocker) return callback({});
    blocker.onBeforeRequest(details, callback);
  });
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = details.requestHeaders;
    headers['Sec-GPC'] = '1';
    headers['DNT'] = '1';
    callback({ requestHeaders: headers });
  });
}
