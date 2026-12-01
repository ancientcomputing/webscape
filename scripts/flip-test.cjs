// Tests "flipping": a plain click on a link to another site loads it in the same
// tab with fresh memory, and Back returns to the old memory exactly.
// Run after `npm run build`:  npx electron scripts/flip-test.cjs
//
//   - a cross-site link flips the tab to a new memory; the old one stays alive
//   - Back and Forward move between the memories
//   - visiting a new page after coming Back wipes the memory that can't be reached
//   - same-site links and sign-in links (OAuth) don't flip
//   - a memory shared with a pop-up opens the link in a new tab instead
//   - a click the page handled itself is left alone
//   - closing the tab closes every memory it held
const { app, BaseWindow, session } = require('electron');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
// Clicks run after the script returns (setTimeout): a click that navigates can
// otherwise dispose the page before executeJavaScript resolves.

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'webscape-flip-test-')));

const hits = [];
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  try {
    let P = 0;
    const server = http.createServer((req, res) => {
      hits.push(req.url);
      const url = new URL(req.url, 'http://x');
      const page = (body, headers = {}) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers });
        res.end(`<!doctype html><html><head><title>${url.pathname}</title></head><body>${body}</body></html>`);
      };
      if (url.pathname === '/a') {
        return page(`
          <a id="cross" href="http://127.0.0.1:${P}/b">cross</a>
          <a id="same" href="http://localhost:${P}/a2">same</a>
          <a id="oauth" href="http://127.0.0.1:${P}/auth?client_id=x&redirect_uri=${encodeURIComponent(`http://localhost:${P}/a`)}">oauth</a>
          <a id="handled" href="http://127.0.0.1:${P}/handled" onclick="event.preventDefault()">handled</a>`,
          { 'set-cookie': 'a=1; Path=/' });
      }
      return page('<p>page</p>', url.pathname === '/b' ? { 'set-cookie': 'b=1; Path=/' } : {});
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    P = server.address().port;
    const server6 = http.createServer((req, res) => server.emit('request', req, res));
    await new Promise((r) => server6.listen(P, '::1', r).on('error', () => r()));

    const { TabManager } = require('../dist/main/tabs.js');
    const win = new BaseWindow({ show: false, width: 1000, height: 700 });
    const tabs = new TabManager(win, () => ({ x: 0, y: 0, width: 1000, height: 700 }), () => {}, () => {});
    const A = `http://localhost:${P}/a`;
    const tab = tabs.create(A);
    const loaded = (path) => until(() => tab.view.webContents.getURL().endsWith(path) && !tab.view.webContents.isLoading(), `${path} loaded`);
    const click = (id) => tab.view.webContents.executeJavaScript(`setTimeout(() => document.getElementById('${id}').click())`, true);
    await loaded('/a');
    const first = tab.partition;
    const firstView = tab.view;

    // A cross-site link flips the tab to fresh memory.
    await click('cross');
    await until(() => tab.index === 1, 'the flip');
    await loaded('/b');
    assert.notEqual(tab.partition, first, 'new memory after the flip');
    assert.equal(tab.legs.length, 2);
    assert.equal(tabs.tabs.length, 1, 'no new tab');
    assert.ok(tabs.canGoBack(tab), 'Back is possible');
    const oldCookies = await session.fromPartition(first).cookies.get({});
    assert.deepEqual(oldCookies.map((c) => c.name), ['a'], 'old memory is still alive');
    const newCookies = await session.fromPartition(tab.partition).cookies.get({});
    assert.deepEqual(newCookies.map((c) => c.name), ['b'], 'new memory holds only the new site');
    console.log('cross-site link flips: ok');

    // Back and Forward move between memories.
    tabs.goBack(tab);
    assert.equal(tab.index, 0);
    assert.equal(tab.view, firstView, 'Back shows the same page, not a reload');
    assert.equal(tab.partition, first);
    assert.ok(tab.url.endsWith('/a'));
    assert.ok(tabs.canGoForward(tab), 'Forward is possible');
    tabs.goForward(tab);
    assert.equal(tab.index, 1);
    assert.ok(tab.url.endsWith('/b'));
    tabs.goBack(tab);
    console.log('Back and Forward: ok');

    // A new page after coming Back: the flipped memory can't be reached, so it's wiped.
    const flippedWc = tab.legs[1].view.webContents;
    await click('same');
    await loaded('/a2');
    assert.equal(tab.index, 0, 'same-site link stays in the tab');
    assert.equal(tab.legs.length, 1, 'unreachable memory dropped');
    await until(() => flippedWc.isDestroyed(), 'its page closed');
    assert.ok(!tabs.canGoForward(tab), 'no Forward');
    console.log('unreachable memory wiped: ok');

    // Sign-in links stay in the memory (the site needs its cookie when you come back).
    await tab.view.webContents.loadURL(A);
    await click('oauth');
    await until(() => hits.some((h) => h.startsWith('/auth')), '/auth');
    await sleep(300);
    assert.equal(tab.index, 0, 'sign-in link did not flip');
    assert.equal(tab.partition, first);
    console.log('sign-in link stays: ok');

    // A click the page handled itself is left alone.
    await tab.view.webContents.loadURL(A);
    await click('handled');
    await sleep(500);
    assert.ok(!hits.includes('/handled'), 'page-handled click not followed');
    assert.equal(tab.index, 0);
    console.log('page-handled click: ok');

    // A memory shared with a pop-up: the link opens in a new tab, and the tab stays.
    await tab.view.webContents.loadURL(A);
    const popup = tabs.create(`http://localhost:${P}/popup`, { partition: tab.partition, linkedTo: tab.id, background: true });
    tabs.select(tab.id);
    await click('cross');
    await until(() => tabs.tabs.length === 3, 'a new tab');
    assert.equal(tab.index, 0, 'shared memory did not flip');
    assert.equal(tab.partition, first);
    const opened = tabs.tabs.find((t) => t !== tab && t !== popup);
    assert.notEqual(opened.partition, first, 'new tab has its own memory');
    tabs.close(opened.id);
    tabs.close(popup.id);
    console.log('shared memory opens a new tab: ok');

    // Closing the tab closes every memory it held.
    await tab.view.webContents.loadURL(A);
    await click('cross');
    await until(() => tab.index === 1, 'second flip');
    const views = tab.legs.map((l) => l.view.webContents);
    tabs.close(tab.id);
    await until(() => views.every((wc) => wc.isDestroyed()), 'all pages closed');
    console.log('closing the tab: ok');

    console.log('FLIP TEST PASSED');
    app.exit(0);
  } catch (err) {
    console.error('FLIP TEST FAILED:', err);
    app.exit(1);
  }
});
