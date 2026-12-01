// Tests workspaces (src/main/tabs.ts): each tab's memory belongs to a workspace.
// Run after `npm run build`:  npx electron scripts/workspaces-test.cjs
//
// Grows with each step of docs/plans/workspaces.md. So far, the model:
//   - every new tab is its own workspace (its own memory)
//   - a pop-up joins its opener's workspace
//   - a workspace covers the sites its pages load, including typed addresses
//   - a flip starts a new workspace; Back returns to the old one
//   - when a workspace's last page closes, it's gone and its memory is wiped
//   - a workspace's tabs stay next to each other (the sidebar draws a tree)
const { app, BaseWindow, session } = require('electron');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
// Clicks run after the script returns (setTimeout): a click that navigates can
// otherwise dispose the page before executeJavaScript resolves.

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
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'seen=1; Path=/' });
      res.end(`<!doctype html><title>${req.url}</title><a id="cross" href="http://127.0.0.1:${P}/other">other</a>`);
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

    // Sites are added as pages load, including a typed address (in place).
    assert.deepEqual([...a.workspace.sites], ['localhost']);
    await a.view.webContents.loadURL(`${I}/typed`);
    await loaded(a, '/typed');
    assert.deepEqual([...a.workspace.sites].sort(), ['127.0.0.1', 'localhost'], 'typed site added');
    assert.equal(a.legs.length, 1, 'typing stays in place');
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

    console.log('WORKSPACES TEST PASSED');
    app.exit(0);
  } catch (err) {
    console.error('WORKSPACES TEST FAILED:', err);
    app.exit(1);
  }
});
