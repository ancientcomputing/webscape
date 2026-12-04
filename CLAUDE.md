# Webscape Wanderer: notes for Claude Code

A private-by-default browser built on Electron (Chromium), Apple Silicon first.
Repo: https://github.com/ancientcomputing/webscape (public, Apache-2.0).
The README covers features, layout and build steps; this file covers how we
work on it and what isn't obvious from the code.

## State as of 1 Dec 2026

- Released code is `v0.1.1`. **Link cleaning (0.2) is built and tested** on
  `main` but not released: on 1 Dec 2026 the user chose not to publish it yet.
  A signed, notarized 0.2.0 DMG was built locally (`release/`, not in git);
  the version in `package.json` is still 0.1.1. Untested by hand: a card
  payment with a bank check (3-D Secure).
- Releases: [0.1.0](https://github.com/ancientcomputing/webscape/releases/tag/v0.1.0)
  and [0.1.1](https://github.com/ancientcomputing/webscape/releases/tag/v0.1.1)
  (Google sign-in fix, gmail.com crash fix, bigger window-drag area, About icon).
- The project's **goals and principles** are in the README ("Goals"): private
  by default, yet it feels like a normal browser. Check new features against
  them. It is a private browser, not an anonymity tool (not "Signal for the
  web"): IP hiding and legal demands are out of scope.
- **Workspaces (0.3) are built** on `main` (`docs/plans/workspaces.md`, every
  step marked done) and **being dogfooded** by the user with
  `docs/plans/dogfood-0.3.md`; fix what that turns up before a release. They replace
  the old "shared tab memory" idea; see [ROADMAP.md](ROADMAP.md). All open questions were settled with
  the user on 1 Dec 2026; its "Decided" list records their calls, and items
  marked "dogfood" should be tried in the real app before being finalised. The
  search workspace is backed by a research report kept outside git (below).
- Known loose ends:
  - One moderate Dependabot alert: `minimatch`, pulled in by electron-builder
    only (build tooling, not shipped). Leave it for Dependabot/upstream.
  - Never tested by hand: Touch ID save and fill of passwords, and bookmarks
    Import/Export buttons in the app (the bookmarks test covers the code).

## How the user likes to work

- Commit and push only when asked ("Commit and push"). Work on `main`.
- **Never** add `Co-Authored-By`, "Generated with Claude Code" or any other
  Claude/Anthropic attribution to commits, PRs or release notes.
- The repo is public. Before every commit, check the staged files hold no
  personal details (names, email addresses, local `/Users/...` paths, machine
  names). For example: `git grep -i -e "/Users/" -e "@gmail" --cached`.
- Don't type into password fields or approve Touch ID / Keychain prompts; leave
  those to the user. GitHub actions that others can see (repo settings,
  comments) need the user's OK unless they asked for them.
- Verify in the real app before saying something works, and say plainly what
  wasn't tested.

## Setting up this Mac

1. Node 24 (CI uses 24; npm 11.19+). `npm ci` must pass with the committed
   lockfile. If npm complains the lockfile is out of sync, regenerate it with
   the same npm CI uses (`npx npm@11.19.1 install`) rather than your local npm,
   and check the diff only adds what you expect. If the Mac's own npm is
   older than 11.19, install with `npx npm@11.19.1 ci` too.
2. Xcode with Swift 6 for the on-device AI helper (`npm run build:ai`).
   Without it the browser still runs, minus Answers. Answers also needs
   Apple Intelligence turned on (macOS 26+).
3. `npm start` renames the dev Electron.app to "Webscape Wanderer" and swaps in
   our icon (`scripts/dev-app-name.mjs`), then builds and launches.
4. For releases only: the **Developer ID Application: ThisBrainAI LLC
   (MP7PDLDJ96)** certificate and its private key must be in this Mac's
   keychain (export as .p12 from the other Mac, import here), and a notarytool
   profile must exist:
   `xcrun notarytool store-credentials locallmlab-notary` (the user enters the
   Apple ID / app-specific password or API key themselves).

## Checks to run before committing

```bash
npm run typecheck
npm run build && WEBSCAPE_SMOKE_TEST=1 npx electron .   # prints SMOKE TEST PASSED
npx electron scripts/vault-test.cjs                     # VAULT TEST PASSED
npx electron scripts/bookmarks-test.cjs                 # BOOKMARKS TEST PASSED
npx electron scripts/reader-test.cjs                    # page reader (Answers)
npx electron scripts/links-test.cjs                     # LINKS TEST PASSED
npx electron scripts/flip-test.cjs                      # FLIP TEST PASSED
npx electron scripts/workspaces-test.cjs                # WORKSPACES TEST PASSED
```

CI (`.github/workflows/ci.yml`, macos-latest) runs all of these plus the AI
helper build. Dependabot opens daily npm PRs (Electron grouped) and weekly
Actions PRs; merge them when CI is green.

## Making a release

1. `npm version X.Y.Z --no-git-tag-version`.
2. Build, sign, notarize and staple (takes ~5 minutes; run it in the background):
   `CSC_NAME="ThisBrainAI LLC (MP7PDLDJ96)" APPLE_KEYCHAIN_PROFILE=locallmlab-notary scripts/release-mac.sh`
3. Open `release/mac-arm64/Webscape Wanderer.app` and check: About shows our
   globe icon and the new version, a few sites load, gmail.com reaches Google's
   sign-in page. Quit any dev copy first (see the single-instance note below).
4. Commit the version bump ("Release X.Y.Z"), tag `vX.Y.Z`, push both.
5. Copy the DMG to `Webscape-Wanderer-X.Y.Z-arm64.dmg` (hyphens, no spaces),
   write `Webscape-Wanderer-X.Y.Z-arm64.dmg.sha256` with `shasum -a 256`, and
   `gh release create vX.Y.Z <dmg> <sha256> --title "Webscape Wanderer X.Y.Z" --notes-file ... --latest`.
   Notes follow the earlier releases: what changed, Install, Requires, Verify.
6. Download the release back and check `shasum -a 256 -c` and
   `spctl --assess --type open --context context:primary-signature -vv <dmg>`
   (expect "Notarized Developer ID").

## Things learned the hard way

- **Google sign-in:** Google rejects a Chromium that claims to be Chrome or
  Firefox ("This browser or app may not be secure"). On `accounts.google.com`
  only, tabs send Electron's own unedited user agent, which Google accepts
  (`privacy.ts`: `isSignInHost`, `signInUserAgent`, `matchSignInIdentity`).
  Don't reintroduce spoofing there.
- **Never call `webContents.setUserAgent` mid-redirect** (`will-redirect`,
  `did-redirect-navigation`): it aborts the navigation or crashes Electron
  (SIGTRAP). Change it only in `did-start-navigation`; a sign-in page reached
  by redirect is reloaded once after `did-navigate`.
- **A workspace's first page** is tracked with `started`, not "no sites yet":
  typing gmail.com adds gmail.com before the first page (on google.com) loads.
- **Workspace memory:** each workspace is one in-memory partition (`tab-<uuid>`,
  no `persist:`), owned by `TabManager` in `tabs.ts`. Pop-ups share their
  opener's (needed for OAuth). A partition is cleared when its last page
  closes. A workspace's sites are its first page's plus typed addresses, never
  pages it passes through (sign-in pages, redirects), or it would "own" them.
  A tab that flips keeps its old view hidden for Back (`legs`).
- **Pages steal keyboard focus** from a field being typed in: Electron moves
  focus to a page as it commits a navigation, and pages focus their own fields
  (Google's sign-in). `onPageFocus` in main hands it back unless the page had a
  pointer press in the last 500 ms ('page:pointer' from the preload, all
  frames); sidebar fields wait ~150 ms before treating a blur as leaving.
- **Pages navigate by script from their own click handlers** (Google's
  results, when signed in), before a bubble-phase listener runs. So the border
  is decided in the capture phase ('page:border', sync); the clicked page is
  then held for 2 s, and its first navigation of any kind (link or script;
  Google ads go via same-site google.com/aclk) becomes the flip or new tab,
  once; others are blocked. During the hold, the same href clicked again, any
  leaving click within 600 ms (Google rewrites result links), and a
  `window.open` from that page (Google ads) all count as the same click. A
  page left behind by a flip may not navigate by itself while hidden. Google's click trackers (`/goto`, `/aclk`,
  googleadservices.com: `isGoogleClickLink`) always leave and go cookieless
  (`held`/`sendAcross` in `tabs.ts`). This fixed one click giving two tabs.
- **Test clicks must not await the navigation:** `executeJavaScript('el.click()')`
  can reject with "Render frame was disposed" on fast CI. Wrap in `setTimeout`.
- **Single instance:** the dev copy and the packaged app share the same
  user-data folder, so whichever starts second just quits. Quit one first.
- **About box icon (macOS):** `setAboutPanelOptions({iconPath})` is ignored on
  macOS; the panel uses the bundle icon. Packaged builds get `build/icon.icns`.
  For dev, `dev-app-name.mjs` copies it over `electron.icns` and re-registers
  the bundle with `lsregister -f`, since macOS caches icons.
- **Window dragging (modern look):** the whole sidebar is
  `-webkit-app-region: drag`; anything clickable opts out with `no-drag` in
  `styles.css`. New clickable sidebar elements must be covered by that rule.
- **Smoke test** (`WEBSCAPE_SMOKE_TEST=1`) uses a temp user-data folder and
  skips the single-instance lock, so it can run beside an open browser.
- **Computer-use background control can't move windows** (drags don't reach
  the window server). Check drag regions with `getComputedStyle(el)['-webkit-app-region']`
  and ask the user to try the real drag.
- `safeStorage` uses the async API (`encryptStringAsync`/`decryptStringAsync`);
  vaults written by the old sync API must still open (the vault test checks).
- **Referrer:** dropping the `Referer` header in `onBeforeSendHeaders` does
  not clear `document.referrer`. Link clicks set `referrerPolicy` on the link
  in `page-preload.ts` instead; the header drop is only a backstop.
- **Google result links** are now `google.com/goto?url=<token>` plus an
  `<a ping>` beacon. They look same-site from the results page, so treat them
  as leaving the site (`leavesSite` in `links.ts`).
- **Research reports** (from deep research) go in `research_notes/` and
  `reports/` at the repo root and must never be committed: they're listed in
  `.git/info/exclude`, which is per clone, so add them there on a new Mac.
  The search-workspace report is "Web search privacy and security risks"; it
  exists only on the Mac where it was written.
