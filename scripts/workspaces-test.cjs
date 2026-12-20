// Tests workspaces (src/main/tabs.ts): each tab's memory belongs to a workspace.
// Run after `npm run build`:  npx electron scripts/workspaces-test.cjs
//
// Grows with each step of docs/plans/workspaces.md. So far, the model:
//   - every new tab is its own workspace (its own memory)
//   - a pop-up joins its opener's workspace
//   - a workspace covers its first page's site and typed addresses, not pages
//     it merely passes through
//   - a flip starts a new workspace; Back returns to the old one
//   - when a workspace's last page closes, it's gone and its memory is wiped
//   - a workspace's tabs stay next to each other (the sidebar draws a tree)
//   - renaming a workspace, and closing all its tabs at once
//   - going in: new-tab links join the workspace that owns the site (most
//     recently used first), except search results
//   - the border going out: links stay within the page's site and the
//     workspace's sites; search results and /goto links always leave
//   - Add to Workspace, and removing the added site's data when its tab closes
//   - a pop-up that closes itself takes its tab with it
const { app, BaseWindow, session } = require('electron');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
// Clicks run after the script returns (setTimeout): a click that navigates can
// otherwise dispose the page before executeJavaScript resolves.

// An uncaught error would otherwise show a dialog and hang the test.
process.on('uncaughtException', (err) => {
  console.error('WORKSPACES TEST FAILED (uncaught):', err);
  app.exit(1);
});
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'webscape-workspaces-test-')));

const until = (pred, what, ms = 10000) =>
  new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      const v = pred();
      if (v) return resolve(v);
      if (Date.now() - start > ms) return reject(new Error(`timed out waiting for ${what}`));
      setTimeout(tick, 50);
    };
    tick();
  });

app.whenReady().then(async () => {
  try {
    let P = 0;
    const server = http.createServer((req, res) => {
      if (req.url === '/self-closing') {
        res.writeHead(200, { 'content-type': 'text/html' });
        return res.end('<!doctype html><title>pop-up</title><script>setTimeout(() => window.close(), 200)</script>');
      }
      if (req.url === '/bounce') {
        res.writeHead(302, { location: `http://127.0.0.1:${P}/landed` });
        return res.end();
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'seen=1; Path=/' });
      res.end(`<!doctype html><title>${req.url}</title><a id="cross" href="http://127.0.0.1:${P}/other">other</a>
        <a id="blank" target="_blank" href="http://localhost:${P}/joined">joined</a>
        ${req.url === '/peek' ? '' : '<script>localStorage.setItem("k", location.pathname)</script>'}`);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    P = server.address().port;
    const server6 = http.createServer((req, res) => server.emit('request', req, res));
    await new Promise((r) => server6.listen(P, '::1', r).on('error', () => r()));
    const L = `http://localhost:${P}`;
    const I = `http://127.0.0.1:${P}`;

    const { TabManager } = require('../dist/main/tabs.js');
    const win = new BaseWindow({ show: false, width: 1000, height: 700 });
    const tabs = new TabManager(win, () => ({ x: 0, y: 0, width: 1000, height: 700 }), () => {}, () => {});
    const loaded = (tab, p) => until(() => tab.view.webContents.getURL().endsWith(p) && !tab.view.webContents.isLoading(), `${p} loaded`);

    // Every new tab is its own workspace.
    const a = tabs.create(`${L}/a`);
    const b = tabs.create(`${L}/b`);
    await loaded(a, '/a');
    await loaded(b, '/b');
    assert.notEqual(a.workspace.id, b.workspace.id, 'separate workspaces');
    assert.notEqual(a.partition, b.partition, 'separate memories');
    assert.equal(a.workspace.users, 1);
    const state = tabs.state();
    assert.equal(state.find((t) => t.id === a.id).workspaceId, a.workspace.id, 'workspace id reaches the UI');
    console.log('new tabs are separate workspaces: ok');

    // A pop-up joins its opener's workspace.
    const popup = tabs.create(`${L}/popup`, { partition: a.partition, linkedTo: a.id, background: true });
    assert.equal(popup.workspace, a.workspace, 'pop-up shares the workspace');
    assert.equal(a.workspace.users, 2);
    tabs.close(popup.id);
    assert.equal(a.workspace.users, 1);
    console.log('pop-up joins its opener: ok');

    // A workspace covers its first page's site and sites you type, not pages it
    // passes through (sign-in pages, redirects): those would make it "own" them.
    assert.deepEqual([...a.workspace.sites], ['localhost']);
    await a.view.webContents.loadURL(`${I}/passing-through`);
    await loaded(a, '/passing-through');
    assert.deepEqual([...a.workspace.sites], ['localhost'], 'a page it passes through adds nothing');
    tabs.navigateTyped(a, `${I}/typed`);
    await loaded(a, '/typed');
    assert.deepEqual([...a.workspace.sites].sort(), ['127.0.0.1', 'localhost'], 'typed site added');
    assert.equal(a.legs.length, 1, 'typing stays in place');
    // Typing an address that lands on another site (gmail.com -> mail.google.com):
    // the workspace covers both, the typed site and the first page's.
    const g = tabs.create(); // the start page: no site yet
    await until(() => !g.view.webContents.isLoading(), 'start page');
    tabs.navigateTyped(g, `${L}/bounce`);
    await loaded(g, '/landed');
    assert.deepEqual([...g.workspace.sites].sort(), ['127.0.0.1', 'localhost'], 'typed site and first page both covered');
    tabs.close(g.id);
    console.log('sites tracked: ok');

    // A flip starts a new workspace; Back returns to the old one.
    await b.view.webContents.executeJavaScript(`setTimeout(() => document.getElementById('cross').click())`, true);
    await until(() => b.index === 1, 'flip');
    await loaded(b, '/other');
    const old = b.legs[0].workspace;
    assert.notEqual(b.workspace.id, old.id, 'flip makes a new workspace');
    assert.deepEqual([...b.workspace.sites], ['127.0.0.1']);
    tabs.goBack(b);
    assert.equal(b.workspace, old, 'Back returns to the old workspace');
    console.log('flip and Back: ok');

    // Closing the last page of a workspace removes it and wipes its memory.
    const partitions = b.legs.map((l) => l.workspace.partition);
    assert.ok((await session.fromPartition(partitions[0]).cookies.get({})).length > 0, 'memory has cookies before');
    tabs.close(b.id);
    for (const p of partitions) assert.equal(tabs.workspaceByPartition(p), undefined, 'workspace gone');
    await new Promise((r) => setTimeout(r, 300));
    for (const p of partitions) assert.equal((await session.fromPartition(p).cookies.get({})).length, 0, 'memory wiped');
    console.log('last page closes, workspace wiped: ok');

    // A tab joining a workspace is placed after that workspace's last tab (the sidebar draws it as one tree).
    const x = tabs.create(`${L}/x`);
    const y = tabs.create(`${L}/y`, { partition: a.partition, background: true });
    const order = tabs.tabs.map((t) => t.id);
    assert.equal(order.indexOf(y.id), order.indexOf(a.id) + 1, 'joins right after its workspace');
    assert.ok(order.indexOf(x.id) > order.indexOf(y.id), 'other tabs stay after it');
    console.log('workspace tabs stay together: ok');

    // Renaming, and closing a whole workspace.
    tabs.renameWorkspace(a.workspace.id, '  Kilimanjaro   research  ');
    assert.equal(a.workspace.name, 'Kilimanjaro research', 'name is tidied');
    assert.equal(tabs.state().find((t) => t.id === a.id).workspaceName, 'Kilimanjaro research', 'name reaches the UI');
    tabs.renameWorkspace(a.workspace.id, '   ');
    assert.equal(a.workspace.name, null, 'an empty name goes back to the site');
    const ws = a.workspace;
    tabs.closeWorkspace(ws.id);
    assert.ok(!tabs.tabs.includes(a) && !tabs.tabs.includes(y), 'all its tabs closed');
    assert.ok(tabs.tabs.includes(x), 'other workspaces untouched');
    assert.equal(tabs.workspaceById(ws.id), undefined, 'workspace gone');
    console.log('rename and close workspace: ok');

    // Going in: a link opened in a new tab joins the workspace that owns its site.
    const home = tabs.create(`${L}/home`);
    await loaded(home, '/home');
    const away = tabs.create(`${I}/away`);
    await loaded(away, '/away');
    const before = tabs.tabs.length;
    await away.view.webContents.executeJavaScript(`setTimeout(() => document.getElementById('blank').click())`, true);
    await until(() => tabs.tabs.length === before + 1, 'the new tab');
    const joined = tabs.tabs.find((t) => t.url.endsWith('/joined'));
    assert.equal(joined.workspace, home.workspace, 'joined the workspace that owns the site');
    console.log('new-tab link joins the owning workspace: ok');

    // ...but never from a search page, and never through Google's /goto.
    assert.notEqual(tabs.openLink(`${L}/r1`, 'https://duckduckgo.com/?q=x').workspace, home.workspace, 'search result stays fresh');
    assert.notEqual(tabs.openLink(`${L}/r2`, 'https://www.google.com/search?q=x').workspace, home.workspace, 'Google result stays fresh');
    assert.notEqual(tabs.openLink('https://www.google.com/goto?url=t', `${L}/home`).workspace.partition, home.partition, '/goto stays fresh');
    // A site nobody owns: fresh.
    assert.equal(tabs.openLink('http://unowned.invalid/', `${L}/home`).workspace.users, 1, 'unowned site is fresh');
    console.log('search results stay fresh: ok');

    // Two workspaces own the site: the most recently used wins.
    const second = tabs.create(`${L}/second`); // like ⌘N: a separate workspace on the same site
    await loaded(second, '/second');
    assert.notEqual(second.workspace, home.workspace);
    tabs.select(home.id);
    assert.equal(tabs.openLink(`${L}/mru1`, `${I}/away`).workspace, home.workspace, 'most recent: home');
    tabs.select(second.id);
    assert.equal(tabs.openLink(`${L}/mru2`, `${I}/away`).workspace, second.workspace, 'most recent: second');
    console.log('most recently used workspace wins: ok');

    // The border going out: a link stays if it goes to a site the workspace covers.
    const t = tabs.create(`${L}/t`);
    await loaded(t, '/t');
    tabs.navigateTyped(t, `${I}/typed2`); // typing covers 127.0.0.1 too
    await loaded(t, '/typed2');
    tabs.navigateTyped(t, `${L}/t2`);
    await loaded(t, '/t2');
    await t.view.webContents.executeJavaScript(`setTimeout(() => document.getElementById('cross').click())`, true);
    await loaded(t, '/other');
    assert.equal(t.legs.length, 1, 'a covered site stays in place (no flip)');
    console.log('link to a covered site stays: ok');

    const border = (from, href) => tabs.borderFor(t, from, href);
    assert.equal(border(`${L}/t2`, 'http://unowned.invalid/'), 'flip', 'an uncovered site leaves');
    assert.equal(border('https://duckduckgo.com/?q=x', `${L}/covered`), 'flip', 'search results leave even to covered sites');
    assert.equal(border('https://www.google.com/search?q=x', 'https://www.google.com/search?q=x&tbm=isch'), 'stay', 'links within the search site stay');
    assert.equal(border(`${L}/t2`, 'https://www.google.com/goto?url=tok'), 'flip', '/goto always leaves');
    assert.equal(border('https://www.google.com/search?q=x', 'https://www.google.com/aclk?sa=L&ai=x'), 'flip', 'Google ad links always leave');
    assert.equal(border(`${L}/t2`, 'https://accounts.google.com/signin'), 'stay', 'sign-in links stay');
    assert.equal(border('https://idp.invalid/login', 'https://idp.invalid/forgot'), 'stay', "links within the page's own site stay");
    console.log('border rules: ok');

    // Add to Workspace: the page reloads inside the other workspace; its site is
    // admitted until its last tab there closes, then its data is removed.
    const hostTab = tabs.create(`${L}/host`);
    await loaded(hostTab, '/host');
    const H = hostTab.workspace;
    const guest = tabs.create(`${I}/guest`);
    await loaded(guest, '/guest');
    const moved = tabs.addToWorkspace(guest.id, H.id);
    assert.ok(!tabs.tabs.includes(guest), 'the original tab is closed');
    assert.equal(moved.workspace, H, 'reloaded inside the chosen workspace');
    await loaded(moved, '/guest');
    assert.ok(H.sites.has('127.0.0.1') && H.admitted.has('127.0.0.1'), 'site admitted');
    assert.equal(tabs.state().find((x) => x.id === moved.id).admitted, true, 'marked as added in the UI');
    const hSes = session.fromPartition(H.partition);
    const domains = async () => (await hSes.cookies.get({})).map((c) => c.domain).sort();
    assert.deepEqual(await domains(), ['127.0.0.1', 'localhost'], 'both sites have cookies in the workspace');
    assert.equal(await moved.view.webContents.executeJavaScript('localStorage.getItem("k")'), '/guest');
    tabs.close(moved.id);
    await until(() => !H.admitted.size, 'admission ends');
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(await domains(), ['localhost'], "the added site's cookies are gone; the workspace's own stay");
    assert.ok(!H.sites.has('127.0.0.1'), 'site no longer covered');
    const peek = tabs.create(`${I}/peek`, { partition: H.partition, background: true });
    await loaded(peek, '/peek');
    assert.equal(await peek.view.webContents.executeJavaScript('localStorage.getItem("k")'), null, "the added site's storage is gone");
    assert.equal(await hostTab.view.webContents.executeJavaScript('localStorage.getItem("k")'), '/host', "the workspace's own storage stays");
    console.log('add to workspace, then removal on close: ok');

    // A sign-in pop-up that closes itself when it's done (Claude's does): its
    // tab goes away, and nothing breaks.
    const opener = tabs.create(`${L}/opener`);
    await loaded(opener, '/opener');
    const count = tabs.tabs.length;
    await opener.view.webContents.executeJavaScript(`setTimeout(() => window.open('${L}/self-closing', 'signin', 'width=400,height=400'))`, true);
    await until(() => tabs.tabs.length === count + 1, 'the pop-up tab');
    const pop = tabs.tabs.find((x) => x.linkedTo === opener.id);
    assert.equal(pop.workspace, opener.workspace, 'pop-up joined its opener');
    await until(() => tabs.tabs.length === count, 'the pop-up closed itself');
    assert.ok(!tabs.tabs.includes(pop), "its tab is gone");
    tabs.state(); // must not throw
    assert.ok(tabs.canGoBack(opener) !== undefined);
    console.log('self-closing pop-up: ok');

    console.log('WORKSPACES TEST PASSED');
    app.exit(0);
  } catch (err) {
    console.error('WORKSPACES TEST FAILED:', err);
    app.exit(1);
  }
});
