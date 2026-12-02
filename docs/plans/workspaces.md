# Build plan: workspaces in memory (0.3)

Written 1 Dec 2026 against `main` after link cleaning (`ed6cd1d`). What and
why are in [ROADMAP.md](../../ROADMAP.md#workspaces); this covers how. Scope
is 0.3 only: workspaces that live in memory. The search workspace (0.4) and
keeping workspaces across a quit (0.5) get their own plans.

## Decisions

All made with the user on 1 Dec 2026. The rule behind them: memory carries
across sites only when **you** choose the destination (typing, a bookmark,
Add to Workspace), never when a **page** does (a link).

1. **A single tab is a workspace of one.** Any workspace can have more tabs.
2. **Typing an address is always in place.** On nytimes.com, type latimes.com
   in the address bar: the page becomes latimes.com, in the same tab and
   workspace, with the same memory, and Back returns to nytimes.com. The
   workspace now covers both sites. This holds whatever the workspace's size.
   Trade-off, accepted: typing a new site into a Gmail tab carries the Google
   sign-in along.
3. **"New" commands lead with the address.** No blank new tab first:
   - **⌘T, New Tab** in this workspace: the address box opens (titled with the
     workspace), you type, and the tab opens in this workspace.
   - **⌘N, New Workspace:** the same, but the tab opens in a fresh workspace,
     even if another workspace already has that site. Two nytimes.com
     workspaces stay separate unless you connect them with Add to Workspace.
   - Esc cancels; nothing is created.
4. **Links cross the border, in every workspace.** A link to another site
   (Google `/goto` and other wrappers count, as in 0.2) leaves the workspace
   with fresh memory:
   - In a **workspace of one**, the tab flips in place to a fresh workspace.
     The old workspace stays alive, hidden, while it's in that tab's Back
     history, so Back flips back to it. When it drops out of the history (or
     the tab closes), it's wiped.
   - In a **bigger workspace**, the link opens in a new tab with a fresh
     workspace, and the tab you clicked in stays put.
5. **Going in.** A link that opens a **new tab** to a site another workspace
   owns (docs.google.com from Slack while Gmail is open) opens in that
   workspace, signed in. Search results never do. If two workspaces own the
   site, the one used most recently wins.
6. **Bookmarks.** A plain click (and middle-click, and the Bookmarks menu)
   opens a bookmark in a fresh workspace, as today. Right-click on a bookmark
   in the sidebar, toolbar or Bookmarks page offers **Open Here** (in place,
   like typing), **Open in New Tab** (this workspace, like ⌘T) and **Open in
   New Workspace** (like ⌘N).

## The model

| Today | 0.3 |
|---|---|
| Each `Tab` has a `partition`; pop-ups reuse the opener's | Each `Tab` belongs to a `Workspace`; the workspace owns the partition |
| `linkedTo` marks pop-ups | `parentId` places a tab in its workspace's tree; pop-ups are children of their opener |
| `partitionUsers` counts tabs per partition | The workspace counts its tabs; when the last one closes, its memory is wiped (same code as today) |

```ts
interface Workspace {
  id: number;
  partition: string;          // tab-<uuid>, in memory as today
  name: string | null;        // null until renamed; shown as its site
  sites: Set<string>;         // sites it covers: its first page's, plus any you typed or added (not pages it passes through)
  admitted: Map<string, Set<number>>; // sites brought in with Add to Workspace -> tabs showing them
}
```

`siteOf` and `leavesSite` from `links.ts` decide what belongs where.

## Where it goes in the code

| Piece | Where |
|---|---|
| Workspace model, tree order, routing (`workspaceFor(url)`) | `src/main/tabs.ts` (`TabManager`), with a new `src/main/workspaces.ts` if it grows |
| Tab state for the UI: `workspaceId`, `parentId`, `depth`, `workspaceName`, `admitted` | `src/shared/types.ts` (`TabState`) |
| ⌘T (New Tab), ⌘N (New Workspace), Rename, Add to Workspace, Close Workspace; the address box opening for a new tab or workspace | `src/main/main.ts` (menu and `ui:` handlers); a tab context menu built in main and shown on right-click in the sidebar |
| Tree in the sidebar: indentation, collapse | `src/ui/ui.ts` (`renderTabs`), `styles.css` |
| Classic tree in Legacy mode: dotted lines, [+]/[–] box | `src/ui/legacy.css` |
| Rename field | inline in the sidebar (`ui.ts`); Electron has no text prompt dialog |
| Bookmark right-click menu (Open Here / in New Tab / in New Workspace) | `src/ui/ui.ts` (sidebar, toolbar, Bookmarks page) and `openBookmarkUrl` in `main.ts`, which already supports opening in the current tab |
| Border going out on link clicks | `src/preload/page-preload.ts` (extends the link-click hook from 0.2) |
| Flip in place with Back (workspace of one) | `TabManager`: a tab holds a stack of views, one per workspace it has flipped through |
| Admitted sites: cleanup when their last tab closes | `TabManager.close`, using `session.cookies` and `clearStorageData({ origin })` |

New clickable sidebar elements (tree toggles, rename field) must opt out of
window dragging with `no-drag` in `styles.css` (see CLAUDE.md).

## Behaviour, piece by piece

1. **Opening tabs.** ⌘T and ⌘N open the floating address box (as ⌘L does
   today), labelled "New tab in <workspace>" or "New workspace"; Return
   creates the tab, Esc creates nothing. Links opened in a new tab go through
   one routing function: the workspace that owns the URL's site (decision 5),
   else a new workspace. Pop-ups (`window.open` with features) join their
   opener, as today. The start page is still shown by Home.
2. **Going out on a link click.** The page preload's click hook asks main
   whether the link leaves the workspace (its home site plus admitted sites;
   Google `/goto` and other wrappers count as leaving, as in 0.2). If it does,
   it cancels the click and main either flips the tab (workspace of one) or
   opens a new tab (bigger workspace), as in decision 4. Only plain
   left-clicks are handled; ⌘-clicks and middle-clicks already open new tabs
   and go through routing.
3. **Typed addresses** navigate in place and add the site to the workspace
   (decision 2).
4. **Redirects and scripted navigations stay.** Server redirects and
   `location.href` changes are not border-checked, so single sign-on flows
   (Google → your company's sign-in page → back) keep working. Search results
   still leave because the *click* is checked.
5. **Add to Workspace** (tab right-click → Add to Workspace → choose) reloads
   the tab's current page inside the chosen workspace and closes the old one.
   The page's site is admitted for as long as it has tabs there; when the last
   one closes, that site's cookies and storage are removed from the
   workspace's memory. Drag and drop comes later, if it can be made reliable.
6. **Tree.** A workspace's tabs are indented under the tab it started from.
   When that tab closes, the next one becomes the root. The tree can be
   collapsed. Admitted tabs carry a small "admitted" label.
7. **Names.** Shown on the root tab; Rename from its right-click menu. No
   colours.

## Risks to check first

1. **Cancelling link clicks.** Stopping a click in the preload's capture phase
   must not break pages that handle their own cross-site links. Try Gmail,
   Google Docs, Slack web and a news site.
2. **Removing one site's data from a shared memory.** Check that clearing
   chatgpt.com's cookies and storage leaves Google's sign-in intact.
3. **Sign-in flows that hop across sites.** A Google Workspace account with
   company single sign-on goes through another site and back by redirect. It
   must stay in the workspace (item 4 above).
4. **Flipping with Back.** The riskiest part. A tab that flips keeps the old
   view hidden; Back at the start of the new view's history swaps the old one
   back, and Forward swaps again. The Back/Forward buttons, the menu and
   swipe gestures must all agree, and a hidden view must be wiped as soon as
   it can no longer be reached. Prototype this first; if it can't be made
   reliable, fall back to opening a new tab in a workspace of one too.
5. **Performance.** Every link click already makes one synchronous call to
   main (0.2); this adds a workspace lookup, still small.

## Tests

New `scripts/workspaces-test.cjs` (prints `WORKSPACES TEST PASSED`, added to
CI and CLAUDE.md), using `TabManager` with local servers as in the links
test:

- tabs in one workspace share cookies; separate workspaces don't
- ⌘T adds to the current workspace; ⌘N starts a fresh one, even for a site
  another workspace has
- typing another site navigates in place and keeps the memory
- a link to another site: in a workspace of one the tab flips to fresh memory
  and Back flips it back; in a bigger workspace it opens a new tab; a
  same-site link does neither
- routing: a new tab to another workspace's site opens there
- a bookmark opens in a fresh workspace; Open Here keeps the tab's memory
- pop-ups join their opener
- admitting a site, then closing its tab, removes that site's cookies and
  keeps the workspace's own
- closing the last tab wipes the workspace's memory

The smoke test's check that "each tab gets its own session" changes to
"each new workspace gets its own session".

## Manual checks

- Sign in to Gmail, ⌘T, open Docs and Drive: all signed in.
- A link in an email (Gmail alone in its workspace) flips the tab to the
  site, not signed in to anything; Back returns to Gmail, still signed in.
- With Gmail and Docs open, a link in an email opens in a new tab instead.
- Google search inside the workspace; a result opens outside it.
- ChatGPT: Add to Workspace → Google, then "Continue with Google" goes
  straight through. Close the ChatGPT tab: Gmail is still signed in, and a
  new ChatGPT tab is signed out.
- The tree, collapse and rename in both looks; window dragging still works
  around the new controls.

## Order of work

1. Prototype flipping with Back (risk 4) on its own, since the fallback
   changes the design.
2. Model only: workspaces own partitions, every tab is a workspace of one.
   Nothing visible changes; all tests pass. **Done:** `Workspace` in
   `tabs.ts` (id, partition, name, sites, users), each tab leg points at one,
   sites are added as pages load, `workspaceId` reaches the UI state;
   `scripts/workspaces-test.cjs` (in CI) covers it.
3. The tree in both looks. **Done:** a workspace's other tabs are indented
   under its first tab (`renderTabs` in `ui.ts`); tabs joining a workspace are
   placed after its last tab. Modern: a thin line curving into the last child,
   and a chevron on the first tab that folds the workspace (showing a count).
   Legacy: dotted connector lines and a [+]/[–] box. A folded workspace still
   shows the active tab. Checked in the app in both looks with a pop-up.
4. ⌘T and ⌘N leading with the address; Rename. **⌘T and ⌘N done:** File →
   New Tab (⌘T) and New Workspace (⌘N) open the address box first, labelled
   "New tab in <site>" or "New workspace" (the floating box in the modern
   look, the Location field in Legacy); Return creates the tab, Esc or
   clicking away creates nothing. The sidebar's + and "New tab" buttons do ⌘T.
   Checked in the app in both looks. **Rename done:** right-click a tab (or
   File → Rename Workspace…) → Name/Rename Workspace… edits the name in place
   on the workspace's first tab; Return saves, Esc cancels, an empty name goes
   back to the site. The same menu has New Tab in This Workspace and Close
   Workspace.
   **Found in the app:** a page that finishes loading takes keyboard focus
   from any field you're typing in (Electron moves focus to a page as it
   commits). Main now hands focus back to the field being edited after a
   commit (`TabManager.onPageCommit`), and the sidebar fields wait a moment
   before treating a blur as leaving.
5. Routing in. **Done:** `TabManager.openLink` sends a link opened in a new
   tab (target=_blank, ⌘-click, middle-click, and the border's new-tab case)
   to the workspace that owns its site, most recently used first. Links from
   search pages (`isSearchPage`) and Google `/goto` links stay fresh, as do
   bookmarks, Answers results and Open Link in New Private Tab. **Changed while
   building:** a workspace's sites are now only its first page's and typed
   addresses (`navigateTyped`); pages it merely passes through, such as
   sign-in pages, no longer count, or a ChatGPT workspace that signed in with
   Google would "own" google.com. Checked in the app.
6. The border going out, including the flip. **Done:** `leavesWorkspace` in
   `tabs.ts`. A plain link click stays if it goes to the page's own site or to
   any site the workspace covers (first page and typed addresses); otherwise
   it flips (workspace of one) or opens a new tab (bigger workspace), joining
   the owning workspace if there is one. Search results always leave, except
   links within the search site (Images, the next page); Google `/goto` links
   always leave; sign-in links always stay. Covered by the workspaces test;
   live, a Google result still flips with no referrer, and Back/Forward work.
7. Add to Workspace and admitted-site cleanup. **Done:** tab right-click →
   Add to Workspace → choose reloads the page inside that workspace and closes
   the original (`TabManager.addToWorkspace`). Its site is admitted: covered
   by the border, marked "added" in the sidebar, and its page origins are
   recorded. When no tab in the workspace shows that site any more (checked
   when a tab closes, not on navigation, so a sign-in hop doesn't trigger it),
   its data is removed with `session.clearData({ origins,
   originMatchingMode: 'third-parties-included' })` plus its cookies by
   domain; the workspace's own data stays. Covered by the workspaces test
   (cookies and localStorage). Not tried by hand: the right-click menu itself.
8. Tests, docs, dogfood, then 0.3. **Done except dogfooding:** bookmark
   right-click (Open in New Workspace / Open in New Tab in This Workspace /
   Open Here) added; README rewritten around workspaces ("Workspaces"
   section, shortcuts, CI); permission prompts now say a grant lasts while the
   tab and any others sharing its memory are open. Dogfood checklist:
   [dogfood-0.3.md](dogfood-0.3.md). Not in 0.3: offering Add to Workspace
   automatically on "Continue with Google".

## Prototype: flipping with Back (1 Dec 2026)

Built first, as risk 4 asked, and it holds up. Each tab now holds a list of
"legs", one per memory it has flipped through (`TabManager` in `tabs.ts`).

- A plain left-click on a link that leaves the site flips the tab: a new view
  with fresh memory loads the link, and the old view stays alive, hidden.
  Today every tab is a workspace of one, so this applies to all tabs now; a
  tab whose memory is shared with a pop-up opens the link in a new tab
  instead.
- Back at the start of a leg's history shows the previous leg (the same page,
  not a reload); Forward goes the other way. The buttons, the menu (⌘[ ⌘])
  and the page's right-click menu all go through `TabManager.goBack/goForward`.
  There is no swipe-gesture handling to keep in step.
- Visiting a new page after coming Back drops the later legs and wipes their
  memory, as a browser drops Forward history.
- The preload decides in the bubble phase, after the page's own handlers, so a
  click the page handled itself is left alone. Modified clicks and `_blank`
  links aren't touched (they open new tabs).
- **Found while building:** "Sign in with Google" can be a plain link to
  `accounts.google.com` or an OAuth request. Flipping those would break sign-in
  (the site checks a cookie it set before you left), so links to sign-in hosts
  and OAuth authorization URLs (`client_id` with `redirect_uri` or
  `response_type`) stay (`isSignInFlow` in `links.ts`).
- Tested by `scripts/flip-test.cjs` (in CI), and live: Google result →
  Wikipedia flips to a memory with no Google cookies and no referrer; Back
  returns to the Google page in its original memory; Forward returns.
- Tried by hand in the dev build (Google results, Back, Gmail links): no problems.
