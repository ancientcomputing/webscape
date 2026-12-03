// Link cleaning: what happens to a URL when you leave one site for another.
// Pure functions with no Electron dependency, so the tests can run them directly.
//
//   1. Redirect wrappers (google.com/url?q=…, l.facebook.com/l.php?u=…) are
//      skipped: the browser goes straight to the destination.
//   2. Tracking tags (utm_*, gclid, fbclid…) are removed, but only when the
//      destination is a different site, so a site's own parameters keep working.
import { getDomain, getDomainWithoutSuffix } from 'tldts';

/** Query parameters that only exist to track you. */
const TRACKING_PARAMS = new Set([
  'fbclid', 'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid', 'msclkid', 'yclid', 'twclid', 'ttclid',
  'igshid', 'igsh', 'mc_cid', 'mc_eid', '_hsenc', '_hsmi', 'mkt_tok', 'oly_anon_id', 'oly_enc_id',
  'vero_id', 'vero_conv', 'li_fat_id', 'srsltid', 'ref_src', 'ref_url', '__s', 's_cid', 'wickedid',
]);
/** Share-tracking ids used by specific sites only (elsewhere these names can be meaningful). */
const SITE_TRACKING_PARAMS: Record<string, string[]> = {
  'youtube.com': ['si', 'feature', 'pp'],
  'youtu.be': ['si', 'feature'],
  'spotify.com': ['si'],
  'twitter.com': ['s', 't'],
  'x.com': ['s', 't'],
  'amazon.com': [
    'ref_', 'pd_rd_r', 'pd_rd_w', 'pd_rd_wg', 'pf_rd_p', 'pf_rd_r', 'content-id',
    // Ad-click ids (the affiliate "tag" is left alone)
    'adgrpid', 'hvadid', 'hvbmt', 'hvdev', 'hvlocint', 'hvlocphy', 'hvnetw', 'hvqmt', 'hvrand', 'hvpone',
    'hvptwo', 'hvpos', 'hvtargid', 'hydadcr',
  ],
};

function parse(raw: string): URL | null {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u : null;
  } catch {
    return null;
  }
}

/** Remove tracking parameters from an http(s) URL. Anything else is returned unchanged. */
export function stripTracking(raw: string): string {
  const u = parse(raw);
  if (!u || !u.search) return raw;
  const host = u.hostname.replace(/^www\./, '');
  const siteParams = Object.entries(SITE_TRACKING_PARAMS).find(([d]) => host === d || host.endsWith(`.${d}`))?.[1] ?? [];
  let changed = false;
  for (const key of [...u.searchParams.keys()]) {
    const k = key.toLowerCase();
    if (k.startsWith('utm_') || TRACKING_PARAMS.has(k) || siteParams.includes(k)) {
      u.searchParams.delete(key);
      changed = true;
    }
  }
  return changed ? u.toString() : raw;
}

/**
 * The site a URL belongs to: its registrable domain (mail.google.com and
 * docs.google.com are both "google.com"). Hosts without one, such as localhost
 * or an IP address, are their own site.
 */
export function siteOf(raw: string): string | null {
  const u = parse(raw);
  if (!u) return null;
  // Private suffixes (github.io, …) count, as they do for Chromium's own idea of a site.
  return getDomain(u.hostname, { allowPrivateDomains: true }) ?? u.hostname;
}

/** True if both URLs are http(s) and belong to the same site. */
export function sameSite(a: string, b: string): boolean {
  const sa = siteOf(a);
  return sa !== null && sa === siteOf(b);
}

/** Is this a Google host (google.com, google.co.uk, www.google.de…)? */
function isGoogle(host: string): boolean {
  return getDomainWithoutSuffix(host) === 'google';
}

/** Where a known redirect wrapper keeps its destination, or null if this isn't one. */
function wrappedTarget(u: URL): string | null {
  const host = u.hostname.toLowerCase();
  const path = u.pathname;
  const q = (name: string) => u.searchParams.get(name);
  if (isGoogle(host) && path === '/url') return q('q') ?? q('url');
  if ((host === 'youtube.com' || host.endsWith('.youtube.com')) && path === '/redirect') return q('q');
  if ((host === 'l.facebook.com' || host === 'lm.facebook.com') && path === '/l.php') return q('u');
  if (host === 'l.instagram.com') return q('u');
  if (host === 'duckduckgo.com' && path.startsWith('/l/')) return q('uddg');
  if (host === 'out.reddit.com') return q('url');
  if (host === 'steamcommunity.com' && path.startsWith('/linkfilter/')) return q('u') ?? q('url');
  return null;
}

/** Follow known redirect wrappers (up to 3 deep) to the real destination. Returns the URL unchanged if it isn't wrapped. */
export function unwrapRedirect(raw: string): string {
  let url = raw;
  for (let i = 0; i < 3; i++) {
    const u = parse(url);
    const target = u && wrappedTarget(u);
    if (!target || !parse(target)) break;
    url = target;
  }
  return url;
}

/**
 * Clean a top-level navigation from the page at `from` (empty for a new tab)
 * to `to`. Wrappers are always skipped; tracking tags are removed only when
 * the destination is a different site.
 */
export function cleanNavigation(from: string, to: string): string {
  const dest = unwrapRedirect(to);
  return sameSite(from, dest) ? dest : stripTracking(dest);
}

/**
 * Google's click trackers, whose destination is hidden and can't be unwrapped:
 * result links (google.com/goto?url=<token>) and ad links (google.com/aclk,
 * /pagead/aclk, googleadservices.com). They always lead off Google, so they
 * count as leaving, and are followed without Google's cookies.
 */
export function isGoogleClickLink(raw: string): boolean {
  const u = parse(raw);
  if (!u) return false;
  const host = u.hostname.toLowerCase();
  if (host === 'googleadservices.com' || host.endsWith('.googleadservices.com')) return true;
  return isGoogle(host) && (u.pathname === '/goto' || u.pathname === '/aclk' || u.pathname.startsWith('/pagead/aclk'));
}

/**
 * Does following this link take you to another site? True for an ordinary
 * cross-site link, for a wrapper that leads elsewhere, and for Google's /goto
 * links, whose destination is hidden but is (almost always) another site.
 */
export function leavesSite(from: string, href: string): boolean {
  if (isGoogleClickLink(href)) return true;
  return !sameSite(from, unwrapRedirect(href));
}

/** Hosts that only sign people in. Links to them stay in the tab's memory. */
const SIGN_IN_HOSTS = new Set(['accounts.google.com', 'appleid.apple.com', 'login.microsoftonline.com', 'login.live.com']);

/**
 * Is this link the start of a sign-in ("Sign in with Google" as a plain link,
 * or any OAuth authorization request)? Those must stay in the tab's memory:
 * the site checks, when you come back, a cookie it set before you left.
 */
export function isSignInFlow(raw: string): boolean {
  const u = parse(raw);
  if (!u) return false;
  if (SIGN_IN_HOSTS.has(u.hostname)) return true;
  const p = u.searchParams;
  return p.has('client_id') && (p.has('redirect_uri') || p.has('response_type'));
}

/**
 * Is this a search engine's results page? Links from it never join an existing
 * workspace: search results always open with fresh memory.
 */
export function isSearchPage(raw: string): boolean {
  const u = parse(raw);
  if (!u) return false;
  const host = u.hostname.toLowerCase();
  const q = u.searchParams.has('q') || u.searchParams.has('p');
  if (isGoogle(host)) return u.pathname === '/search' || u.pathname === '/webhp';
  if (/(^|\.)duckduckgo\.com$/.test(host)) return q || u.pathname.startsWith('/html') || u.pathname.startsWith('/lite');
  if (/(^|\.)bing\.com$/.test(host)) return u.pathname === '/search';
  if (/(^|\.)(search\.)?yahoo\.com$/.test(host)) return u.pathname.startsWith('/search');
  if (/(^|\.)(search\.brave\.com|startpage\.com|ecosia\.org|kagi\.com)$/.test(host)) return q || u.pathname.startsWith('/search');
  return false;
}
