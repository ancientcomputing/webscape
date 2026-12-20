# Dogfood checklist: link cleaning (0.2) and workspaces (0.3)

For trying `main` by hand before a release. Each item says what to do and
what should happen. Tick it, or note what happened instead. Items marked
**(decide)** are behaviours we agreed to judge by feel; say whether they feel
right.

## Before you start

- Quit the packaged Webscape Wanderer if it's open (it shares a profile with
  the dev copy, and the second one to start just quits).
- `git pull`, then `npm start`.
- Try both looks for anything visual: View → Legacy Mode (⇧⌘L) switches.

## 1. Workspaces in the sidebar

- [ ] **Tree.** Open a site, then ⌘T and another page on the same site. The
  second tab is indented under the first, with a line (modern) or dotted lines
  and a [–] box (Legacy).
- [ ] **Fold.** Click the chevron (modern, shows a count when folded) or the
  [–]/[+] box (Legacy). The other tabs hide; the tab you're on stays visible.
- [ ] **Window dragging.** In the modern look, drag the window by empty parts
  of the sidebar near a tree and its fold button. The window moves, and the
  button still clicks.
- [ ] **Rename.** Right-click a tab → Name Workspace…, or File → Rename
  Workspace…. Type a name, Return. It shows in bold before the first tab's
  title. Esc cancels; an empty name goes back to the site.
- [ ] **Close Workspace.** Right-click a tab in a workspace of two or more →
  Close Workspace (N Tabs). All of its tabs close, and nothing else.

## 2. New tabs and new workspaces

- [ ] **⌘T** opens the address box first, labelled "New tab in <site>". Type
  an address, Return: the tab opens in that workspace.
- [ ] **⌘N** is labelled "New workspace". The tab opens on its own, even for a
  site another workspace has (two nytimes.com workspaces stay separate).
- [ ] **Esc**, or clicking away, after ⌘T or ⌘N creates nothing.
- [ ] **While a page loads.** Type an address, press Return, then immediately
  ⌘T and type. Your typing stays in the box (a page finishing its load used to
  take focus).
- [ ] The sidebar's **+** and **New tab** buttons do ⌘T.

## 3. Signed in where you work

- [ ] Sign in to Gmail. ⌘T → docs.google.com, then drive.google.com: both
  signed in, no second sign-in or 2FA.
- [ ] In Gmail, Google Search (google.com/search) inside the same workspace is
  signed in. That's expected.
- [ ] **Typing in place (decide).** On nytimes.com, type latimes.com: same
  tab, and Back returns to nytimes.com. Memory carries over between them. Does
  that feel right?

## 4. Links leave, and Back brings you home

- [ ] **Gmail email links.** Gmail opens every link in an email in a new tab.
  It opens with fresh memory, not signed in to anything, and the Gmail tab
  stays signed in. (No Back to Gmail: it's a new tab.)
- [ ] **A workspace of one switches in place.** ⌘N → a Google search (or any
  page whose links open in the same tab, such as a news article). Click a
  result. The same tab switches to the site with fresh memory. Back returns
  to the results without reloading; Forward goes to the site again.
- [ ] **A bigger workspace opens a new tab.** Do the same from a Google search
  inside the Gmail workspace (⌘T from Gmail). The result opens in a new tab;
  the search tab stays.
- [ ] **Going back then somewhere new.** In the workspace of one: click result
  A, press Back, then click result B. The tab switches to B; Back returns to
  the results, and Forward goes to B, not A (A's memory was wiped).
- [ ] **Search results always leave.** Click a result to a site one of your
  workspaces already has. It still gets fresh memory.
  Links within the search site (Images, page 2) stay.
- [ ] **Search ads.** In a Google search inside the Gmail workspace, click a
  sponsored result or store. One new tab (fresh memory) opens at the
  advertiser; the search tab stays on the results.
- [ ] **New-tab links join the right workspace.** With Gmail open, ⌘-click a
  docs.google.com link on some other site (or open one from a page that opens
  links in new tabs). It opens in the Google workspace, signed in.
- [ ] **Clean arrival.** On a page you reached by a link, the address has no
  `utm_…`, `gclid`, `fbclid` tags, and no `google.com/url` or `/goto` step in
  the history.

## 5. Sign-in keeps working

- [ ] gmail.com → Google's sign-in page, no "browser may not be secure".
- [ ] "Sign in with Google" on another site (ChatGPT, for example), in a
  pop-up and, if you find one, as a full-page link. Both finish signed in.
- [ ] "Sign in with Apple" somewhere, if you have it.
- [ ] A work account with company single sign-on (Google → your company's
  sign-in page → back), if you have one.

## 6. Add to Workspace

- [ ] Gmail open and signed in. ⌘N → chatgpt.com. Right-click the ChatGPT tab
  → Add to Workspace → the Google one. The page reloads inside the Google
  workspace and shows **added**.
- [ ] "Continue with Google" on ChatGPT goes straight through.
- [ ] Close the ChatGPT tab. Gmail is still signed in. ⌘N → chatgpt.com: signed
  out (its data was removed from the Google workspace).
- [ ] **(decide)** Is right-click → Add to Workspace easy enough to find, or
  should it be offered when you choose "Continue with Google"?

## 7. Bookmarks

- [ ] A plain click on a bookmark (sidebar, Legacy toolbar, Bookmarks page,
  Bookmarks menu) opens it in a fresh workspace.
- [ ] Right-click a bookmark: Open in New Workspace, Open in New Tab in This
  Workspace, Open Here. Each does what it says; Open Here keeps the tab's
  memory, like typing.

## 8. Two accounts (decide)

- [ ] ⌘N → gmail.com, sign in to account A. ⌘N → gmail.com, sign in to account
  B. Both stay signed in, separately. Which one does a new-tab Google link from
  another site go to? (The most recently used one.) Is that what you'd want?

## 9. Things never tried by hand before

- [ ] A card payment that goes through a bank check (3-D Secure). Link
  cleaning never rewrites form posts, but it hasn't been tried.
- [ ] Touch ID save and fill of a password.
- [ ] Bookmarks Import and Export buttons.
- [ ] A permission prompt (camera, location): "Allow" lasts until the tab and
  any others sharing its memory are closed.

## Known gaps (not bugs)

- Link shorteners (`t.co`, `bit.ly`) aren't unwrapped.
- After some ad redirects, the landing page's scripts can still see the
  search engine's address, though no `Referer` header is sent.
- Typing a new site into a Gmail tab carries the Google sign-in along (agreed).
- Removing an added site clears what it stored in that workspace; it can't
  clear what other sites stored about it.

## Reporting

For anything that's off: what you did, what happened, which look (modern or
Legacy), and the address if it's site-specific.
