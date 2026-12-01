# Roadmap

Ideas we plan to build. Nothing here is promised or scheduled yet. Each one
should serve the [goals and principles](README.md#goals) in the README.

## Workspaces

**Problem.** Each tab has its own memory, so a sign-in only lasts inside the tab
it happened in. Sign in to Gmail, then open Google Docs or ChatGPT in a new tab
and choose "Continue with Google": Google doesn't know you there, so it asks for
the full sign-in and two-factor check again. In the Gmail tab itself it goes
straight through. Today the only way to reuse a sign-in is to stay in that one
tab. This is private, but it doesn't feel like a normal browser.

**Idea.** Make the **workspace**, not the tab, the basic unit. A workspace is
one identity, one memory and the tabs that use it.

- **A tab is the smallest workspace.** A link from a search result, a bookmark
  or ⌘T opens as a one-tab workspace with empty memory, as tabs do today.
- **A workspace can grow.** Add tabs, admit other sites, give it a name (for
  example "Google"), or choose to keep it across a quit.
- **Inside a workspace it's a normal browser.** Tabs share sign-ins, cookies and
  storage, so Gmail, Docs and Drive work together without signing in again.
- **The border is controlled.**
  - *Going in:* a site joins a workspace only if it belongs there or you admit
    it. For example, "Continue with Google" on ChatGPT offers to let ChatGPT
    into the Google workspace for that tab only.
  - *Going out:* a link to a site outside the workspace opens in a new, clean
    workspace with no cookies, referrer or tracking tags from the old one.

One concept replaces three. Other browsers separate who you're signed in as
(profiles), how tabs are organised (tab groups, windows) and saved tab sets
(Edge's workspaces), and none of them line up. Here the sidebar shows exactly
which tabs can see each other's memory.

**How it should behave.**

- Workspaces are shown as groups in the sidebar, with their tabs inside.
- A workspace's memory is wiped when its last tab closes, unless you chose to
  keep it. Pop-ups already work this way: they join their opener's memory.
- Admitting a site is temporary by default. When the last tab of that site in
  the workspace closes, the permission ends and the site's cookies and storage
  are removed from the workspace's memory.
- While a site is admitted, the workspace's identity can see it. For example,
  Google scripts and buttons on chatgpt.com carry your Google sign-in. The
  prompt should say so.
- Keeping a workspace across a quit is opt-in, per workspace. Its memory is
  written to disk only on quit, encrypted, and can expire if unused. Everything
  else is never written to disk.

**Decided.**

- **⌘T inside a workspace** opens a new tab in that workspace, as in a normal
  browser. A separate command opens a fresh one-tab workspace.
- **A workspace's sites default to its domain.** A workspace started on
  mail.google.com covers every `*.google.com` page (Docs, Drive, sign-in).
  You can admit other sites, such as chatgpt.com.
- **YouTube is separate.** youtube.com is its own domain, so it gets its own
  workspace unless you admit it.
- **Search results always leave the workspace.** Google Search can run inside
  the Google workspace, but clicking a result always opens it in a separate,
  clean workspace. This is a built-in exception to the domain rule.
- **Two accounts on one site** (personal and work Google, for example) get no
  special handling for now. We'll dogfood it and decide on the best UX later.
- **In the sidebar, a workspace is a tree,** like forked sessions in Claude
  Code: its other tabs are indented under the tab it started from. Indented
  means "shares memory", which is already how pop-ups are shown.

**Open questions.**

- A dedicated **search workspace**. Searching may be the riskiest thing people
  do online, for privacy (queries reveal intent, health, legal trouble) and
  for security (malicious ads and poisoned results). Search could get its own
  kind of workspace, separate from any identity, where every result opens in a
  fresh, cleaned workspace. As far as we know, no mainstream browser
  separates searching from being signed in. Both claims need research.
- Whether workspaces can be named and coloured, and how the tree looks in
  Legacy mode.
- What happens when you type the address of an outside site into a workspace
  tab: the tab leaves the workspace, or the page opens in a new one.
- Whether a kept workspace expires by time since last use or since sign-in,
  and whether it needs Touch ID to open.
- Whether dragging a tab into a workspace should be allowed. Moving memory
  between tabs that already have pages loaded is probably not worth it.
- Whether to clean links as they leave a workspace (unwrapping Google's
  `google.com/url?q=` redirects, dropping the referrer, removing tracking
  tags). This follows from principle 3 and may come first, since it's useful
  even without workspaces.
