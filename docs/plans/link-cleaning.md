# Build plan: link cleaning (0.2)

Written 1 Dec 2026 against `main` at 0.1.1. What and why are in
[ROADMAP.md](../../ROADMAP.md#link-cleaning-first); this covers how.

## Goal

When you leave a site for another one, nothing about where you came from goes
with you:

1. **Redirect wrappers are skipped.** `google.com/url?q=…` and similar go
   straight to the destination; the wrapper never sees the click.
2. **Google's `/goto` links are followed without Google's cookies,** since
   their destination is hidden in a token and can't be unwrapped.
3. **Click beacons are blocked.** `<a ping>` (hyperlink auditing) is how
   Google logs result clicks in Chromium.
4. **No referrer**, neither the `Referer` header nor `document.referrer`.
5. **Tracking tags are removed** from the destination URL.

This makes principle 3 true as written ("no cookies, no referrer, no tracking
tags").

## Where it goes in the code

| Piece | Where | How |
|---|---|---|
| URL rules | new `src/main/links.ts` | Pure functions, no Electron: `unwrapRedirect(url)`, `stripTracking(url)`, `cleanNavigation(from, to)`, `sameSite(a, b)`. |
| Tracking-tag list | move from `bookmarks.ts` to `links.ts` | `TRACKING_PARAMS` and `SITE_TRACKING_PARAMS` move as they are; `cleanUrl` in bookmarks calls `stripTracking`. One list for both. |
| Site comparison | `links.ts`, using `tldts` | "Same site" means same registrable domain (`mail.google.com` and `docs.google.com` are one site). `tldts-experimental` is already installed through the tracker blocker; add `tldts` as a direct dependency instead of relying on that. Workspaces (0.3) will reuse this. |
| Unwrap and strip | `privacy.ts`, `setupSession`, the existing `onBeforeRequest` | For `mainFrame` GET requests only: if `cleanNavigation` changes the URL, answer with `redirectURL` before the tracker blocker runs. The original request never leaves the browser. |
| `/goto` and beacons | `privacy.ts`, the existing `onBeforeSendHeaders`, plus a new `onHeadersReceived` | Requests to Google's `/goto` go out with no `Cookie` header, and any `Set-Cookie` in the reply is dropped. Requests with a `Ping-To` header (hyperlink auditing) are cancelled. |
| Referrer on link clicks | `src/preload/page-preload.ts` | A capture-phase `click`/`auxclick` listener sets `referrerPolicy = 'no-referrer'` on any link to a different site just before the browser follows it. That clears `document.referrer` as well as the header. |
| Referrer on everything else | `privacy.ts`, `onBeforeSendHeaders` | For cross-site `mainFrame` requests (scripted navigations, redirects), drop the `Referer` header as a backstop. |

### Which navigations are cleaned

- **Cross-site only.** The rules compare the tab's current page with the
  target. Same-site navigations are left alone, so a site's own use of a
  parameter name (YouTube's `pp`, for example) isn't broken.
- **New tabs count as cross-site.** Links opened in a new tab already start a
  fresh tab with `loadURL` and no referrer; they get unwrapping and stripping
  too.
- **GET only.** Form posts, including payment and bank verification
  (3-D Secure) flows, are never rewritten.
- **Top-level pages only.** Frames inside a page are left to the tracker
  blocker.

### Wrappers to unwrap (first list)

| Wrapper | Destination in |
|---|---|
| `google.<tld>/url` | `q` or `url` |
| `youtube.com/redirect` | `q` |
| `l.facebook.com/l.php`, `lm.facebook.com/l.php`, `l.instagram.com` | `u` |
| `duckduckgo.com/l/` | `uddg` |
| `out.reddit.com` | `url` |
| `steamcommunity.com/linkfilter/` | `u` or `url` |

The destination must be `http(s)`, otherwise the link is left alone. Unwrapping
repeats (at most 3 times) for wrappers inside wrappers, then tags are stripped.
Shorteners like `t.co` and `bit.ly` can't be unwrapped without contacting them,
so they're left alone.

## Risks to check first

1. **Is `redirectURL` safe for main-frame navigations?** The tracker blocker
   already uses it, but the Google sign-in fix showed Electron is touchy
   mid-navigation. Prove gmail.com → sign-in → inbox still works before
   anything else. (Nothing here calls `setUserAgent`.)
2. **Do server redirects pass through `onBeforeRequest` again?** Ad clicks go
   through a chain of redirects (`googleadservices.com` → advertiser
   `?gclid=…`). The test checks that a 302 hop to a tagged URL is cleaned.
3. **Does Google still follow `/goto` without cookies?** If it shows an
   interstitial or refuses, the fallback is to let `/goto` keep its cookies
   and only block the beacons, and to note it in Limitations.
4. **Does dropping the `Referer` header leave `document.referrer` set?** In
   Chromium it usually does, which is why link clicks use `referrerPolicy`
   instead. The test reads `document.referrer` on the destination page.
5. **Lost warnings.** Gmail's wrapper sometimes warns about suspicious links.
   Skipping it loses that warning. That fits principle 3, but it goes in
   Limitations.

## Tests

New `scripts/links-test.cjs`, run like the others (`npx electron
scripts/links-test.cjs`, prints `LINKS TEST PASSED`), added to CI and to the
checks in CLAUDE.md.

- **Rules (no browser):** every wrapper in the table, nested wrappers, non-http
  destinations left alone, `t.co` left alone, tags stripped only cross-site,
  same-site URLs unchanged, the bookmark cleaner unchanged (the bookmarks
  test keeps passing).
- **In a real tab:** a local server answers on `localhost` and `127.0.0.1`,
  which are different sites. A page on one links to the other and to a
  redirect that bounces to a tagged URL. The test checks what the server
  received:
  - no tracking tags, including after the redirect hop
  - no `Referer`, and `document.referrer` is empty on the destination page
  - no ping request
  - a same-site link keeps its parameters and referrer
  - a form POST is untouched

  Unwrapping real Google URLs can't be tested locally (google.com forces
  HTTPS), so it's covered by the rules tests and the manual checks.

## Manual checks in the real app

- Google Search, signed out: click a result. It goes straight to the site,
  without `/url` or `/goto` in the history, and Back works.
- The same while signed in to Gmail in that tab.
- A link in a Gmail email.
- DuckDuckGo results, a Facebook or Instagram outbound link, a page with
  `utm_` tags.
- Still work: Google sign-in (gmail.com), "Sign in with Google" and Apple
  pop-ups, a card payment with a bank check if one is handy, YouTube.
- The smoke, vault, bookmarks and reader tests all pass.

## Docs

- README: a "Link cleaning" row in "What makes it different", the wrapper
  list, and Limitations (shorteners not unwrapped, Gmail's link warnings
  skipped, and the `/goto` outcome).
- ROADMAP: mark 0.2 done when released.

## Release

0.2.0, following "Making a release" in CLAUDE.md. Release notes: what's
cleaned, and what isn't.

## Outcome (built 1 Dec 2026)

Built as planned, with these findings:

- **Risk 1:** answering a page load with `redirectURL` is safe. Google
  sign-in (gmail.com → Sign in → accounts.google.com) still works in the app.
- **Risk 2:** server redirect hops do pass through `onBeforeRequest` again,
  so they're cleaned (covered by the test).
- **Risk 3:** Google follows `/goto` without cookies. Live, a result click
  goes `/goto` → Wikipedia with no extra page.
- **Risk 4:** confirmed. Dropping the header leaves `document.referrer` set,
  so link clicks set `referrerPolicy` instead. Live testing also showed that a
  Google result link (google.com → google.com/goto) looks same-site, so the
  preload now asks the main process whether a link *leaves* the site:
  wrappers that lead elsewhere and `/goto` count as leaving.
- `tldts` must be called with `allowPrivateDomains`, as Chromium counts
  private suffixes (`a.github.io` and `b.github.io` are different sites).
- Added Amazon's ad-click parameters (`hvadid`, `adgrpid`…) after seeing them
  survive a DuckDuckGo ad click. The affiliate `tag` is kept.
- Not unwrapped: server-side redirect chains that stay on one site first
  (DuckDuckGo ads go `/l/` → `/y.js` → bing → shop). Their tags are stripped
  and no `Referer` is sent, but the shop's scripts can see `duckduckgo.com` in
  `document.referrer`. Listed in Limitations.
