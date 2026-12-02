# Roadmap

Ideas we plan to build, in order. Nothing here is promised or scheduled yet.
Each one should serve the [goals and principles](README.md#goals) in the
README.

## Milestones

Each release is small enough to dogfood before the next one starts. A build
plan for each is written just before work on it begins, against the code as it
is then, in [docs/plans/](docs/plans/).

| Release | What ships | Build plan |
|---|---|---|
| 0.2 | Link cleaning | [link-cleaning.md](docs/plans/link-cleaning.md) |
| 0.3 | Workspaces in memory only: the tree, ⌘T, borders, admitting sites, bringing tabs in, renaming (built on `main`, being dogfooded) | [workspaces.md](docs/plans/workspaces.md), [dogfood checklist](docs/plans/dogfood-0.3.md) |
| 0.4 | The search workspace | to do |
| 0.5 | Keeping workspaces across a quit: encrypted save, 30+30-day expiry and holding area, one Touch ID per launch, lock on sleep | to do |

## Link cleaning (first)

**Problem.** When you follow a link to another site, the click can still be
traced: redirect wrappers log it, the referrer tells the destination where you
came from, and tracking tags ride along in the URL. This works against
principle 3, and both workspaces and the search workspace below depend on it.

**Idea.** On every link that goes to a different site:

- **Unwrap redirects.** Links through `google.com/url?q=…`, Facebook's
  `l.php` and similar wrappers go straight to the real destination, so the
  wrapper never sees the click. Google's `google.com/goto` links hide the
  destination in a token and can't be unwrapped; they're followed without any
  Google cookies instead.
- **Send no referrer.** Not even the origin, which browsers send by default.
- **Strip tracking tags** (`utm_*`, `gclid`, `msclkid` and others), reusing the
  list the bookmark cleaner already uses.

It doesn't need workspaces: each new tab already starts with empty memory, so
it's useful on its own and ships first.

## Workspaces

**Problem.** Each tab has its own memory, so a sign-in only lasts inside the tab
it happened in. Sign in to Gmail, then open Google Docs or ChatGPT in a new tab
and choose "Continue with Google": Google doesn't know you there, so it asks for
the full sign-in and two-factor check again. In the Gmail tab itself it goes
straight through. Today the only way to reuse a sign-in is to stay in that one
tab. This is private, but it doesn't feel like a normal browser.

**Idea.** Make the **workspace**, not the tab, the basic unit. A workspace is
one identity, one memory and the tabs that use it.

- **A tab is the smallest workspace,** a workspace of one.
- **A workspace can grow.** Add tabs, admit other sites, give it a name (for
  example "Google"), or choose to keep it across a quit.
- **Inside a workspace it's a normal browser.** Tabs share sign-ins, cookies and
  storage, so Gmail, Docs and Drive work together without signing in again.
- **The border is controlled.**
  - *Going in:* a site joins a workspace only if it belongs there or you admit
    it. For example, Add to Workspace lets ChatGPT into the Google workspace
    until its tab closes, so "Continue with Google" goes straight through.
    (Offering this automatically when you choose "Continue with Google" is a
    later idea; 0.3 has the manual command.)
  - *Going out:* a link to a site outside the workspace leaves it, with fresh
    memory and no cookies, referrer or tracking tags from the old one.

The rule behind the border: memory carries across sites only when **you**
choose the destination (typing an address, Add to Workspace), never when a
**page** does (a link).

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

- **"New" commands lead with the address,** with no blank tab first: ⌘T
  (New Tab) asks for an address and opens it in the current workspace; ⌘N
  (New Workspace) opens it in a fresh workspace, even if another workspace
  already has that site. Two workspaces on the same site stay separate unless
  you connect them.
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
- **In Legacy mode, the tree is drawn the classic way:** dotted connector
  lines and a [+]/[–] box on the root tab to collapse it, as in Windows 95
  Explorer. One-tab workspaces look like tabs do today.
- **Workspaces can be renamed.** No colours for now.
- **Typing an address is always in place,** as in today's browsers: on
  nytimes.com, type latimes.com and the tab goes there with the same memory,
  and Back returns. The workspace now covers both sites. (So typing a new
  site into a Gmail tab carries the Google sign-in along; accepted.)
- **Links to other sites leave the workspace.** In a workspace of one, the
  tab flips in place to fresh memory, and Back flips back to the old
  workspace, which stays alive while it's in the tab's history. In a bigger
  workspace, the link opens in a new tab with fresh memory.
- **Going in:** a link that opens a new tab to a site another workspace owns
  (docs.google.com from Slack while Gmail is open) opens in that workspace,
  signed in. Search results never do.
- **Bookmarks** open in a fresh workspace on a plain click, as today.
  Right-click offers Open Here, Open in New Tab (this workspace) and Open in
  New Workspace.
- **Bringing a tab into a workspace reloads it there.** A tab can't change its
  memory once a page has loaded, so its page is reloaded inside the target
  workspace (losing any sign-in or form input it had). Done by dragging, if
  dragging can be made bug-free, or by right-click → Add to Workspace → choose.
  To be dogfooded.
- **Kept workspaces expire by time since last use.** An unused workspace first
  moves to a holding area, where it can still be restored, and is later
  removed completely. After 30 days unused it moves to the holding area; 30
  days later it's removed.
- **Kept workspaces unlock with Touch ID,** never a typed password. Macs
  without Touch ID fall back to the OS keychain alone, as the vault does.
- **One Touch ID per launch** unlocks everything at once: kept workspaces, the
  password vault and bookmarks (if they're set to need Touch ID). No prompt per
  workspace, and no Keychain Access-style repeated prompts.
- **Everything locks again when the Mac sleeps,** replacing today's re-lock
  after 10 idle minutes for the vault and bookmarks. Kept workspaces lock too:
  their open tabs stay loaded but are covered until Touch ID, so you come back
  to exactly where you were (as Safari does with private windows).
- **Search gets its own workspace.** Searches from the address bar, and
  Answers, run in a search workspace with no sign-ins, and every result opens
  in a fresh, cleaned one-tab workspace. Search isn't the commonest way people
  get hurt online (email phishing, stolen passwords and social-media scams
  cause more harm), but it's where privacy and security meet: queries reveal
  intent and logs with names removed still identify people (AOL, 2006); courts
  in Colorado (2023) and Pennsylvania (2025) let "keyword warrant" evidence
  stand; and search is the main route to sites you've never visited, which
  malicious ads and poisoned results exploit (2022–2026). As far as we know,
  no mainstream browser separates searching from your sign-ins and isolates
  every result by default. It doesn't hide your IP address, stop keyword
  warrants against the search engine, or stop you pasting a command or
  running a download (principle 5). Google now hides result destinations
  behind `google.com/goto` redirects, which results must follow without
  Google's cookies.
