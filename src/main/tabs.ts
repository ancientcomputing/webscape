import { BaseWindow, clipboard, ipcMain, Menu, session, WebContents, WebContentsView, WebPreferences } from 'electron';
import crypto from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { TabState } from '../shared/types';
import { isGoogleClickLink, isSearchPage, isSignInFlow, sameSite, siteOf, unwrapRedirect } from './links';
import { blockedCount, forgetBlockedCount, matchSignInIdentity, setupSession } from './privacy';

/** How long a clicked page is held after a link click that leaves its workspace. */
const BORDER_HOLD_MS = 2000;
/** Two leaving clicks closer together than this are one click (a double-click). */
const DOUBLE_CLICK_MS = 600;

/** A view's page, or null once it's gone (a page that closed itself leaves its view without one). */
function pageOf(view: WebContentsView): WebContents | null {
  const wc = view.webContents as WebContents | undefined;
  return wc && !wc.isDestroyed() ? wc : null;
}

export const START_PAGE = pathToFileURL(path.join(__dirname, '../ui/newtab.html')).href;

/** The start page, styled for the current UI mode (the hash tells the page which look to use). */
export function startPageUrl(legacy: boolean): string {
  return legacy ? `${START_PAGE}#legacy` : START_PAGE;
}

export function isStartPage(url: string): boolean {
  return url.split('#')[0] === START_PAGE;
}
const ERROR_PAGE = pathToFileURL(path.join(__dirname, '../ui/error.html')).href;

/**
 * A workspace: one memory (an in-memory partition) and the tabs that use it.
 * Every tab starts as a workspace of one; pop-ups join their opener's.
 * When its last tab closes, its memory is wiped.
 */
export interface Workspace {
  readonly id: number;
  readonly partition: string;
  /** Set by renaming; until then the workspace is shown by its site. */
  name: string | null;
  /** Sites (registrable domains) it covers: its first page's, plus any you typed. Pages it merely
   *  passes through (sign-in pages, redirects) don't count. */
  readonly sites: Set<string>;
  /** Pages (leg views) that use it. */
  users: number;
  /** Whether its first page has loaded (that page's site is always covered). */
  started: boolean;
  /** Sites brought in with Add to Workspace, and the page origins they used here.
   *  When no tab in the workspace shows such a site any more, its data is removed. */
  readonly admitted: Map<string, { origins: Set<string> }>;
  /** Order in which its tabs were last shown (higher is more recent; for choosing between workspaces on the same site). */
  lastUsed: number;
}

/**
 * One memory a tab has been through. A link to another site "flips" the tab to
 * a fresh memory; the old one stays alive, hidden, so Back can return to it.
 */
interface Leg {
  view: WebContentsView;
  workspace: Workspace;
  /** The view's history length when the tab flipped away from it. If it changes
   *  (a new page was visited after coming Back), the legs after it are gone. */
  lengthAtFlip?: number;
}

export interface Tab {
  id: number;
  /** The view showing now (legs[index].view). */
  view: WebContentsView;
  /** Its workspace (legs[index].workspace) and that workspace's partition. */
  workspace: Workspace;
  partition: string;
  legs: Leg[];
  index: number;
  linkedTo: number | null;
  title: string;
  /** The URL the user is on (for error pages: the URL that failed). */
  url: string;
  loading: boolean;
  hasLoginForm: boolean;
}

function tabPreferences(partition: string): WebPreferences {
  return {
    // No "persist:" prefix: Chromium keeps this partition's cookies, storage
    // and cache in memory only, and it shares nothing with any other partition.
    partition,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webSecurity: true,
    spellcheck: false,
    safeDialogs: true,
    navigateOnDragDrop: false,
  };
}

export function displayUrl(url: string): string {
  return isStartPage(url) ? '' : url;
}

export class TabManager {
  readonly tabs: Tab[] = [];
  activeId: number | null = null;
  /** When true the sidebar UI is showing a full-size panel (the vault) over the page area. */
  private overlay = false;
  private nextId = 1;
  /** Legacy mode: square page corners and the retro start page. */
  legacy = false;
  /** Pages whose link click is leaving the workspace: how, and whether it has happened yet. */
  private readonly held = new WeakMap<WebContents, { what: 'flip' | 'new-tab'; from: string; href: string; started: number; until: number; done: boolean }>();
  /** Live workspaces by partition. */
  private readonly workspaces = new Map<string, Workspace>();
  private nextWorkspaceId = 1;
  private useCount = 0;

  constructor(
    private readonly win: BaseWindow,
    private readonly bounds: () => Electron.Rectangle,
    private readonly changed: () => void,
    /** Give keyboard focus back to the address bar. */
    private readonly focusAddress: () => void,
  ) {
    // A plain click on a link, in two steps from page-preload.ts:
    //  1. 'page:border' (sync), as the click starts, before the page's own
    //     handlers run: does this click leave the workspace? If so, the page is
    //     held: its first navigation (the link, or the page's own script, as on
    //     Google's results and ads) becomes the flip or new tab, once, and any
    //     other is blocked, even on the same site (ads go via google.com/aclk).
    //  2. 'page:border-go', after the page's handlers, if the page didn't
    //     cancel the click: follow the link that way (if nothing has yet).
    ipcMain.removeAllListeners('page:border');
    ipcMain.on('page:border', (e, from: unknown, href: unknown) => {
      const tab = this.byWebContents(e.sender);
      const what = tab && typeof from === 'string' && typeof href === 'string' ? this.borderFor(tab, from, href) : 'stay';
      e.returnValue = what;
      const prev = this.held.get(e.sender);
      // A second click while the first is still being handled is the same click
      // if it's the same link (a link nested in a link fires twice) or comes as
      // fast as a double-click (Google rewrites result links between the two).
      if (what === 'stay') {
        this.held.delete(e.sender); // a click that stays ends any hold
        return;
      }
      if (prev && Date.now() <= prev.until && (prev.href === href || Date.now() - prev.started < DOUBLE_CLICK_MS)) return;
      this.held.set(e.sender, { what, from: from as string, href: href as string, started: Date.now(), until: Date.now() + BORDER_HOLD_MS, done: false });
    });
    ipcMain.removeAllListeners('page:border-go');
    ipcMain.on('page:border-go', (e, href: unknown) => {
      if (typeof href === 'string') this.sendAcross(e.sender, href);
    });
  }

  get active(): Tab | undefined {
    return this.tabs.find((t) => t.id === this.activeId);
  }

  byWebContents(wc: WebContents): Tab | undefined {
    return this.tabs.find((t) => t.view.webContents === wc);
  }

  /** Join the workspace using `partition`, or start a new one (fresh, hardened memory). */
  private useWorkspace(partition?: string): Workspace {
    let ws = partition ? this.workspaces.get(partition) : undefined;
    if (!ws) {
      ws = { id: this.nextWorkspaceId++, partition: partition ?? `tab-${crypto.randomUUID()}`, name: null, sites: new Set(), admitted: new Map(), users: 0, started: false, lastUsed: ++this.useCount };
      this.workspaces.set(ws.partition, ws);
      setupSession(session.fromPartition(ws.partition), () => (this.win.isDestroyed() ? null : this.win), () => this.changed());
    }
    ws.users++;
    return ws;
  }

  /** The live workspace with this id, if any. */
  workspaceById(id: number): Workspace | undefined {
    for (const ws of this.workspaces.values()) if (ws.id === id) return ws;
    return undefined;
  }

  /** Name a workspace; an empty name goes back to showing its site. */
  renameWorkspace(id: number, name: string | null): void {
    const ws = this.workspaceById(id);
    if (!ws) return;
    ws.name = name?.replace(/\s+/g, ' ').trim().slice(0, 60) || null;
    this.changed();
  }

  /** Close every tab whose current page is in this workspace. */
  closeWorkspace(id: number): void {
    for (const t of this.tabs.filter((t) => t.workspace.id === id)) this.close(t.id);
  }

  /**
   * Open a link in a new tab, joining the workspace that owns its site if there
   * is one (most recently used first), so a link to docs.google.com opens signed
   * in. Search results never join one: links from a search page, and Google's
   * click-tracking links (/goto, /aclk ads), open with fresh memory.
   */
  openLink(url: string, from: string, opts: { background?: boolean } = {}): Tab {
    let owner: Workspace | undefined;
    if (!isSearchPage(from) && !isGoogleClickLink(url)) {
      const site = siteOf(unwrapRedirect(url));
      for (const ws of this.workspaces.values()) {
        if (site && ws.sites.has(site) && (!owner || ws.lastUsed > owner.lastUsed)) owner = ws;
      }
    }
    return this.create(url, { partition: owner?.partition, background: opts.background });
  }

  /** Load an address you typed, in place: the workspace now covers its site too. */
  navigateTyped(tab: Tab, url: string): void {
    const site = siteOf(url);
    if (site) tab.workspace.sites.add(site);
    tab.view.webContents.loadURL(url).catch(() => {});
  }

  /**
   * Add to Workspace: reload this tab's page inside another workspace (a tab
   * can't change its memory once a page has loaded), then close the original.
   * The page's site is admitted there until no tab in that workspace shows it.
   */
  addToWorkspace(tabId: number, workspaceId: number): Tab | undefined {
    const tab = this.tabs.find((t) => t.id === tabId);
    const ws = this.workspaceById(workspaceId);
    if (!tab || !ws || tab.workspace === ws) return undefined;
    const url = tab.url;
    const site = siteOf(url);
    if (site && !ws.sites.has(site)) {
      ws.sites.add(site);
      ws.admitted.set(site, { origins: new Set([new URL(url).origin]) });
    }
    const moved = this.create(url, { partition: ws.partition });
    this.close(tab.id);
    this.select(moved.id);
    return moved;
  }

  /** Is this tab showing a site that was brought into its workspace? */
  isAdmitted(tab: Tab): boolean {
    const site = siteOf(tab.url);
    return !!site && tab.workspace.admitted.has(site);
  }

  /** Workspaces in sidebar order, for the Add to Workspace menu. */
  listWorkspaces(): { id: number; label: string }[] {
    const seen = new Map<number, string>();
    for (const t of this.tabs) {
      const ws = t.workspace;
      if (!seen.has(ws.id)) seen.set(ws.id, ws.name ?? ([...ws.sites][0] || t.title));
    }
    return [...seen].map(([id, label]) => ({ id, label }));
  }

  /** Remove admitted sites that no tab in the workspace shows any more, with their data. */
  private async pruneAdmitted(ws: Workspace): Promise<void> {
    if (!ws.admitted.size || !this.workspaces.has(ws.partition)) return;
    const showing = new Set(this.tabs.filter((t) => t.workspace === ws).map((t) => siteOf(t.url)));
    const ses = session.fromPartition(ws.partition);
    for (const [site, { origins }] of [...ws.admitted]) {
      if (showing.has(site)) continue;
      ws.admitted.delete(site);
      ws.sites.delete(site);
      try {
        // Everything those pages stored, including what their embedded third parties stored there...
        if (origins.size) await ses.clearData({ origins: [...origins], originMatchingMode: 'third-parties-included' });
        // ...and every cookie on the site's domains.
        for (const c of await ses.cookies.get({})) {
          const d = (c.domain ?? '').replace(/^\./, '');
          if (d === site || d.endsWith(`.${site}`)) await ses.cookies.remove(`http${c.secure ? 's' : ''}://${d}${c.path ?? '/'}`, c.name);
        }
      } catch (err) {
        console.warn('[webscape] could not remove an admitted site:', err);
      }
    }
    this.changed();
  }

  /** The live workspace using this partition, if any. */
  workspaceByPartition(partition: string): Workspace | undefined {
    return this.workspaces.get(partition);
  }

  private makeView(partition: string, webContents?: WebContents): WebContentsView {
    const view = webContents ? new WebContentsView({ webContents }) : new WebContentsView({ webPreferences: tabPreferences(partition) });
    view.setBorderRadius(this.legacy ? 0 : 10);
    view.setBackgroundColor('#ffffff');
    return view;
  }

  create(url: string = startPageUrl(this.legacy), opts: { partition?: string; webContents?: WebContents; linkedTo?: number; background?: boolean } = {}): Tab {
    const workspace = this.useWorkspace(opts.partition);
    const partition = workspace.partition;
    const view = this.makeView(partition, opts.webContents);

    const tab: Tab = {
      id: this.nextId++,
      view,
      workspace,
      partition,
      legs: [{ view, workspace }],
      index: 0,
      linkedTo: opts.linkedTo ?? null,
      title: 'New Tab',
      url,
      loading: false,
      hasLoginForm: false,
    };
    // A tab joining a workspace goes after that workspace's last tab, so the
    // sidebar can draw the workspace as one tree. Otherwise: next to the tab
    // that spawned it, or at the end.
    let lastMember = -1;
    this.tabs.forEach((t, i) => {
      if (t.workspace === workspace) lastMember = i;
    });
    const parentIndex = this.tabs.findIndex((t) => t.id === (opts.linkedTo ?? this.activeId));
    if (lastMember >= 0) this.tabs.splice(lastMember + 1, 0, tab);
    else if (opts.linkedTo != null || opts.background) this.tabs.splice(parentIndex + 1, 0, tab);
    else this.tabs.push(tab);

    this.wire(tab, view, partition);
    if (!opts.webContents) view.webContents.loadURL(url).catch(() => {});
    // A blank start page leaves keyboard focus in the address bar. Attaching a
    // loading view can steal native focus, so hand it back once the page is up.
    if (!opts.background) this.select(tab.id, !isStartPage(url));
    if (!opts.background && !opts.webContents && isStartPage(url)) {
      view.webContents.once('did-finish-load', () => {
        if (this.activeId === tab.id) this.focusAddress();
      });
    }
    this.changed();
    return tab;
  }

  private wire(tab: Tab, view: WebContentsView, partition: string): void {
    const wc = view.webContents;
    // A tab can hold hidden views (memories it flipped away from); only the one
    // showing updates the tab.
    const showing = () => tab.view === view;
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    matchSignInIdentity(wc);
    wc.on('focus', () => this.onPageFocus?.(wc));
    // A page that closes itself (a sign-in pop-up when it's done, window.close()):
    // remove its tab, as if you had closed it.
    wc.once('destroyed', () => {
      // (Not when the whole window is going away: everything is destroyed then.)
      if (this.win.isDestroyed()) return;
      if (tab.view === view && this.tabs.includes(tab)) this.close(tab.id);
    });

    wc.on('page-title-updated', (_e, title) => {
      if (!showing()) return;
      tab.title = title;
      this.changed();
    });
    wc.on('did-start-loading', () => {
      if (!showing()) return;
      tab.loading = true;
      this.changed();
    });
    wc.on('did-stop-loading', () => {
      if (!showing()) return;
      tab.loading = false;
      if (!wc.getTitle() || isStartPage(wc.getURL())) tab.title = isStartPage(wc.getURL()) ? 'New Tab' : tab.url;
      this.changed();
    });
    const onNavigate = (url: string) => {
      if (!showing()) return;
      if (url.startsWith(ERROR_PAGE)) {
        tab.url = new URL(url).searchParams.get('u') ?? tab.url;
      } else {
        tab.url = url;
      }
      this.changed();
    };
    // While a click is leaving the workspace, the page's first navigation (the
    // link, or its own script: Google's results do this) becomes the flip or new
    // tab, and any other is blocked.
    // Any navigation, even on the same site: Google's ads go to google.com/aclk
    // first and only then redirect to the advertiser.
    wc.on('will-navigate', (e) => {
      // A page left behind by a flip is kept only so Back can return to it: while
      // hidden, it may not navigate by itself (a slow timer, a late script).
      if (!showing()) {
        e.preventDefault();
        return;
      }
      const hold = this.held.get(wc);
      if (!hold || Date.now() > hold.until) return;
      e.preventDefault();
      this.sendAcross(wc, e.url);
    });
    wc.on('did-start-navigation', (details) => {
      // The blocked-tracker count is per page, not per tab lifetime.
      if (details.isMainFrame && !details.isSameDocument) forgetBlockedCount(wc.id);
    });
    wc.on('did-navigate', (_e, url) => {
      this.held.delete(wc); // a new page: nothing to hold back any more
      // A workspace takes on the site of its first page. (Typed addresses add theirs
      // through navigateTyped; sign-in pages and redirects add nothing.)
      const ws = this.workspaces.get(partition);
      const site = siteOf(url);
      // (Not "no sites yet": typing gmail.com adds gmail.com before the first page,
      // which is on google.com, loads.)
      if (ws && site && !ws.started) {
        ws.started = true;
        ws.sites.add(site);
      }
      if (ws && site) ws.admitted.get(site)?.origins.add(new URL(url).origin);
      if (!showing()) return;
      this.pruneForward(tab);
      tab.hasLoginForm = false;
      onNavigate(url);
      this.onNavigated?.(tab);
    });
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (!isMainFrame || !showing()) return;
      this.pruneForward(tab);
      onNavigate(url);
      this.onNavigated?.(tab);
    });
    wc.on('did-fail-load', (_e, code, description, validatedURL, isMainFrame) => {
      // -3 is ERR_ABORTED (a navigation replaced by another one): not an error.
      if (!isMainFrame || code === -3 || validatedURL.startsWith(ERROR_PAGE)) return;
      const q = new URLSearchParams({ u: validatedURL, e: description });
      wc.loadURL(`${ERROR_PAGE}?${q}`).catch(() => {});
    });
    wc.on('render-process-gone', () => {
      if (!showing()) return;
      tab.title = 'Tab crashed — reload to retry';
      tab.loading = false;
      this.changed();
    });

    wc.setWindowOpenHandler(({ url, disposition }) => {
      if (disposition === 'new-window') {
        // A scripted popup (e.g. "Sign in with…"). It must share the opener's
        // memory and keep window.opener, so it becomes a linked tab.
        return {
          action: 'allow',
          overrideBrowserWindowOptions: { webPreferences: tabPreferences(partition) },
          createWindow: (options) => {
            // Electron passes the popup's already-created WebContents in `options` (untyped).
            const { webContents } = options as { webContents?: WebContents };
            const child = this.create(undefined, { webContents, partition, linkedTo: tab.id });
            return child.view.webContents;
          },
        };
      }
      // A page whose link click is leaving (held) and that also calls
      // window.open (some Google results do): it's the same click, once.
      const hold = this.held.get(wc);
      if (hold && Date.now() <= hold.until) {
        this.sendAcross(wc, url);
        return { action: 'deny' };
      }
      // Links opened in a new tab: into the workspace that owns the site, else fresh memory.
      this.openLink(url, wc.getURL(), { background: disposition === 'background-tab' });
      return { action: 'deny' };
    });

    wc.on('context-menu', (_e, p) => {
      const items: Electron.MenuItemConstructorOptions[] = [];
      if (p.linkURL) {
        items.push(
          { label: 'Open Link in New Private Tab', click: () => this.create(p.linkURL) },
          { label: 'Copy Link', click: () => clipboard.writeText(p.linkURL) },
          { type: 'separator' },
        );
      }
      if (p.isEditable) {
        items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' });
      } else if (p.selectionText) {
        items.push({ role: 'copy' });
      }
      if (items.length && items[items.length - 1].type !== 'separator') items.push({ type: 'separator' });
      items.push(
        { label: 'Back', enabled: this.canGoBack(tab), click: () => this.goBack(tab) },
        { label: 'Forward', enabled: this.canGoForward(tab), click: () => this.goForward(tab) },
        { label: 'Reload', click: () => wc.reload() },
        { type: 'separator' },
        { label: 'Inspect Element', click: () => wc.inspectElement(p.x, p.y) },
      );
      Menu.buildFromTemplate(items).popup();
    });
  }

  // -------------------------------------------------------------------------
  // Flipping: a link to another site loads in the same tab with fresh memory.
  // The memory it left stays alive, hidden, so Back returns to it exactly.
  // -------------------------------------------------------------------------

  /** What a plain click on a link to `href` from the page at `from` should do. */
  borderFor(tab: Tab, from: string, href: string): 'stay' | 'flip' | 'new-tab' {
    if (!this.leavesWorkspace(tab.workspace, from, href) || isSignInFlow(href)) return 'stay';
    // A memory shared with other tabs (a sign-in pop-up) can't be flipped away
    // from in just one of them; open the link beside it instead.
    const sharing = this.tabs.filter((t) => t.partition === tab.partition).length;
    return sharing > 1 ? 'new-tab' : 'flip';
  }

  /**
   * Does a link from the page at `from` to `href` leave this workspace? It stays
   * if it goes to the page's own site or to any site the workspace covers (its
   * first page's and typed ones). Search results always leave (except links
   * within the search site, like its Images tab), and so do Google's opaque
   * /goto result and /aclk ad links.
   */
  leavesWorkspace(ws: Workspace, from: string, href: string): boolean {
    if (isGoogleClickLink(href)) return true;
    const dest = unwrapRedirect(href);
    if (isSearchPage(from)) return !sameSite(from, dest);
    if (sameSite(from, dest)) return false;
    const site = siteOf(dest);
    return !(site && ws.sites.has(site));
  }

  /** Carry out a held click (once): flip the tab, or open the link in a new tab. */
  private sendAcross(wc: WebContents, url: string): void {
    const hold = this.held.get(wc);
    const tab = this.byWebContents(wc) ?? this.tabs.find((t) => t.legs.some((l) => l.view.webContents === wc));
    if (!hold || hold.done || Date.now() > hold.until || !tab) return;
    hold.done = true;
    if (hold.what === 'flip') this.flip(tab, url);
    else this.openLink(url, hold.from);
  }

  flip(tab: Tab, url: string): void {
    if (!this.tabs.includes(tab)) return;
    this.dropLegsAfter(tab, tab.index);
    const leg = tab.legs[tab.index];
    leg.lengthAtFlip = leg.view.webContents.navigationHistory.length();
    const workspace = this.useWorkspace();
    const view = this.makeView(workspace.partition);
    tab.legs.push({ view, workspace });
    this.wire(tab, view, workspace.partition);
    this.showLeg(tab, tab.legs.length - 1);
    tab.url = url;
    tab.title = url;
    view.webContents.loadURL(url).catch(() => {});
    this.changed();
  }

  /** Forward to a later leg is possible only while its leg's history is as it was when the tab flipped. */
  private legForwardValid(tab: Tab): boolean {
    const leg = tab.legs[tab.index];
    const wc = pageOf(leg.view);
    return !!wc && tab.index < tab.legs.length - 1 && leg.lengthAtFlip === wc.navigationHistory.length();
  }

  /** After a new page in the showing leg, the legs after it can't be reached any more: wipe them. */
  private pruneForward(tab: Tab): void {
    if (tab.index < tab.legs.length - 1 && !this.legForwardValid(tab)) this.dropLegsAfter(tab, tab.index);
  }

  private dropLegsAfter(tab: Tab, i: number): void {
    for (const leg of tab.legs.splice(i + 1)) this.closeLeg(leg);
  }

  private closeLeg(leg: Leg): void {
    const wc = pageOf(leg.view);
    if (wc) {
      forgetBlockedCount(wc.id);
      wc.close();
    }
    this.release(leg.workspace);
  }

  private showLeg(tab: Tab, i: number): void {
    const prev = tab.view;
    const leg = tab.legs[i];
    tab.index = i;
    tab.view = leg.view;
    tab.workspace = leg.workspace;
    tab.partition = leg.workspace.partition;
    leg.workspace.lastUsed = ++this.useCount;
    const wc = pageOf(leg.view);
    if (!wc) return;
    const url = wc.getURL();
    if (url) tab.url = url.startsWith(ERROR_PAGE) ? (new URL(url).searchParams.get('u') ?? url) : url;
    tab.title = wc.getTitle() || tab.url;
    tab.loading = wc.isLoading();
    tab.hasLoginForm = false;
    if (this.activeId === tab.id && prev !== leg.view) {
      this.win.contentView.removeChildView(prev);
      this.win.contentView.addChildView(leg.view);
      leg.view.setBounds(this.bounds());
      leg.view.setVisible(!this.overlay);
      if (!this.overlay) wc.focus();
    }
    this.changed();
  }

  canGoBack(tab: Tab): boolean {
    const wc = pageOf(tab.view);
    return !!wc && (wc.navigationHistory.canGoBack() || tab.index > 0);
  }

  canGoForward(tab: Tab): boolean {
    const wc = pageOf(tab.view);
    return !!wc && (wc.navigationHistory.canGoForward() || this.legForwardValid(tab));
  }

  goBack(tab: Tab): void {
    const nav = pageOf(tab.view)?.navigationHistory;
    if (nav?.canGoBack()) nav.goBack();
    else if (tab.index > 0) this.showLeg(tab, tab.index - 1);
  }

  goForward(tab: Tab): void {
    const nav = pageOf(tab.view)?.navigationHistory;
    if (nav?.canGoForward()) nav.goForward();
    else if (this.legForwardValid(tab)) this.showLeg(tab, tab.index + 1);
  }

  select(id: number, focusPage = true): void {
    const next = this.tabs.find((t) => t.id === id);
    if (!next) return;
    const prev = this.active;
    if (prev && prev !== next) this.win.contentView.removeChildView(prev.view);
    this.activeId = id;
    next.workspace.lastUsed = ++this.useCount;
    this.win.contentView.addChildView(next.view);
    next.view.setBounds(this.bounds());
    next.view.setVisible(!this.overlay);
    if (!this.overlay && focusPage) next.view.webContents.focus();
    this.changed();
  }

  selectRelative(delta: number): void {
    if (!this.tabs.length) return;
    const i = this.tabs.findIndex((t) => t.id === this.activeId);
    this.select(this.tabs[(i + delta + this.tabs.length) % this.tabs.length].id);
  }

  selectIndex(i: number): void {
    const tab = i < 0 ? this.tabs.at(-1) : this.tabs[i];
    if (tab) this.select(tab.id);
  }

  close(id: number): void {
    const i = this.tabs.findIndex((t) => t.id === id);
    if (i < 0) return;
    const [tab] = this.tabs.splice(i, 1);
    if (this.activeId === id) {
      this.win.contentView.removeChildView(tab.view);
      this.activeId = null;
      const neighbour = this.tabs[i] ?? this.tabs[i - 1];
      if (neighbour) this.select(neighbour.id);
    }
    const workspaces = new Set(tab.legs.map((l) => l.workspace));
    for (const leg of tab.legs) this.closeLeg(leg);
    for (const ws of workspaces) void this.pruneAdmitted(ws);
    if (!this.tabs.length) this.create();
    this.changed();
  }

  /** When the last page using a workspace closes, wipe its memory. */
  private release(ws: Workspace): void {
    if (--ws.users > 0) return;
    this.workspaces.delete(ws.partition);
    const ses = session.fromPartition(ws.partition);
    ses.clearStorageData().catch(() => {});
    ses.clearCache().catch(() => {});
    ses.clearAuthCache().catch(() => {});
  }

  /**
   * Called when a page takes keyboard focus. Pages take it without being asked:
   * Chromium moves focus to a page as it commits a navigation, and pages focus
   * their own fields (Google's sign-in does), even away from a field you're
   * typing in elsewhere.
   */
  onPageFocus: ((wc: WebContents) => void) | null = null;

  /** Called after a tab's page changes (full navigation or in-page). */
  onNavigated: ((tab: Tab) => void) | null = null;

  /**
   * Cover the page area with a UI page (vault, bookmarks, Answers) or show the
   * active tab. Safe to call repeatedly: focus only moves when it changes.
   */
  setOverlay(on: boolean): void {
    const changed = on !== this.overlay;
    this.overlay = on;
    const tab = this.active;
    if (!tab) return;
    tab.view.setVisible(!on);
    if (changed && !on) tab.view.webContents.focus();
  }

  /** Switch look: square corners in legacy mode, and restyle tabs sitting on the start page. */
  setLegacy(on: boolean): void {
    this.legacy = on;
    for (const t of this.tabs) {
      for (const leg of t.legs) leg.view.setBorderRadius(on ? 0 : 10);
      const wc = pageOf(t.view);
      if (wc && isStartPage(wc.getURL())) wc.loadURL(startPageUrl(on)).catch(() => {});
    }
  }

  layout(): void {
    this.active?.view.setBounds(this.bounds());
  }

  state(): TabState[] {
    return this.tabs.map((t) => {
      const wc = pageOf(t.view);
      let host = '';
      try {
        host = isStartPage(t.url) ? '' : new URL(t.url).host;
      } catch {
        /* ignore */
      }
      return {
        id: t.id,
        title: t.title || host || 'Untitled',
        url: displayUrl(t.url),
        host,
        loading: t.loading,
        secure: t.url.startsWith('https:'),
        canGoBack: this.canGoBack(t),
        canGoForward: this.canGoForward(t),
        blocked: wc ? blockedCount(wc.id) : 0,
        linkedTo: t.linkedTo,
        workspaceId: t.workspace.id,
        workspaceName: t.workspace.name,
        admitted: this.isAdmitted(t),
      };
    });
  }
}

/** Turn address-bar input into a URL: URLs pass through, bare domains get https://, the rest is a DuckDuckGo search. */
export function resolveInput(input: string): string {
  const text = input.trim();
  if (!text) return START_PAGE; // caller swaps in the legacy start page if needed
  if (/^(https?|file|about|data):/i.test(text)) return text;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(text)) return `http://${text}`;
  if (!/\s/.test(text) && /^[^/]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(text)) return `https://${text}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(text)}`;
}
