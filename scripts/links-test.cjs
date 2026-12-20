// Tests link cleaning (src/main/links.ts and the hooks in privacy.ts and page-preload.ts).
// Run after `npm run build`:  npx electron scripts/links-test.cjs
//
//   - the URL rules: wrappers unwrapped, tracking tags stripped only across sites
//   - in a real tab, against local servers (localhost and 127.0.0.1 are two
//     different sites; an HTTPS server answers as www.google.com):
//       - a link to another site arrives with no tags, no Referer, no document.referrer
//       - a link within the site keeps its parameters and referrer
//       - a server redirect to a tagged URL is cleaned
//       - <a ping> beacons are never sent
//       - google.com/url?q=… is never requested; the browser goes straight there
//       - google.com/goto is requested without Google's cookies and can't set any
//       - form posts are left alone
const { app, BaseWindow, session } = require('electron');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
// Clicks run after the script returns (setTimeout): a click that navigates can
// otherwise dispose the page before executeJavaScript resolves.

// Trust the local "google" HTTPS server in every memory (a link click to it flips the tab to a fresh one).
app.on('certificate-error', (event, _wc, _url, _err, _cert, callback) => {
  event.preventDefault();
  callback(true);
});
// www.google.com resolves to this machine; its port is given in the URLs.
app.commandLine.appendSwitch('host-resolver-rules', 'MAP www.google.com 127.0.0.1');
// An uncaught error would otherwise show a dialog and hang the test.
process.on('uncaughtException', (err) => {
  console.error('LINKS TEST FAILED (uncaught):', err);
  app.exit(1);
});
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'webscape-links-test-')));

const hits = []; // { path, headers } as each server saw them
const wait = (pred, what, ms = 10000) =>
  new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      const hit = hits.find(pred);
      if (hit) return resolve(hit);
      if (Date.now() - start > ms) return reject(new Error(`timed out waiting for ${what}`));
      setTimeout(tick, 50);
    };
    tick();
  });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function rulesTests() {
  const { cleanNavigation, unwrapRedirect, stripTracking, sameSite, isGoogleClickLink, leavesSite } = require('../dist/main/links.js');
  const { cleanUrl } = require('../dist/main/bookmarks.js');

  // Wrappers
  assert.equal(unwrapRedirect('https://www.google.com/url?q=https://a.example/x&sa=U'), 'https://a.example/x');
  assert.equal(unwrapRedirect('https://www.google.co.uk/url?url=https://a.example/'), 'https://a.example/');
  assert.equal(unwrapRedirect('https://www.youtube.com/redirect?q=https://a.example/'), 'https://a.example/');
  assert.equal(unwrapRedirect('https://l.facebook.com/l.php?u=https%3A%2F%2Fa.example%2F&h=x'), 'https://a.example/');
  assert.equal(unwrapRedirect('https://l.instagram.com/?u=https%3A%2F%2Fa.example%2F'), 'https://a.example/');
  assert.equal(unwrapRedirect('https://duckduckgo.com/l/?uddg=https%3A%2F%2Fa.example%2F'), 'https://a.example/');
  assert.equal(unwrapRedirect('https://out.reddit.com/t3_x?url=https%3A%2F%2Fa.example%2F'), 'https://a.example/');
  assert.equal(unwrapRedirect('https://steamcommunity.com/linkfilter/?u=https://a.example/'), 'https://a.example/');
  // Nested, non-http destinations, non-wrappers, shorteners
  assert.equal(
    unwrapRedirect('https://www.google.com/url?q=' + encodeURIComponent('https://l.facebook.com/l.php?u=https%3A%2F%2Fa.example%2F')),
    'https://a.example/',
  );
  assert.equal(unwrapRedirect('https://www.google.com/url?q=javascript:alert(1)'), 'https://www.google.com/url?q=javascript:alert(1)');
  assert.equal(unwrapRedirect('https://www.google.com/search?q=https://a.example/'), 'https://www.google.com/search?q=https://a.example/');
  assert.equal(unwrapRedirect('https://www.notgoogle.com/url?q=https://a.example/'), 'https://www.notgoogle.com/url?q=https://a.example/');
  assert.equal(unwrapRedirect('https://t.co/abc123'), 'https://t.co/abc123');

  // Sites
  assert.ok(sameSite('https://mail.google.com/', 'https://docs.google.com/x'));
  assert.ok(sameSite('https://www.bbc.co.uk/', 'https://news.bbc.co.uk/'));
  assert.ok(!sameSite('https://a.github.io/', 'https://b.github.io/'));
  assert.ok(!sameSite('http://localhost:1/', 'http://127.0.0.1:1/'));
  assert.ok(!sameSite('', 'https://a.example/'));

  // Tags go only when leaving for another site
  assert.equal(cleanNavigation('https://news.example/', 'https://shop.example/p?utm_source=x&id=3&gclid=y'), 'https://shop.example/p?id=3');
  assert.equal(cleanNavigation('', 'https://shop.example/p?fbclid=y'), 'https://shop.example/p');
  assert.equal(cleanNavigation('https://www.youtube.com/', 'https://www.youtube.com/watch?v=1&pp=x'), 'https://www.youtube.com/watch?v=1&pp=x');
  assert.equal(
    cleanNavigation('https://www.google.com/search?q=x', 'https://www.google.com/url?q=https://shop.example/?utm_medium=y%26id%3D1'),
    'https://shop.example/?id=1',
  );
  assert.equal(stripTracking('https://a.example/p?id=1'), 'https://a.example/p?id=1');
  assert.equal(stripTracking('mailto:a@b.example?utm_source=x'), 'mailto:a@b.example?utm_source=x');

  assert.equal(
    stripTracking('https://www.amazon.com/s?k=book&tag=aff-20&adgrpid=1&hvadid=2&hvdev=c'),
    'https://www.amazon.com/s?k=book&tag=aff-20',
  );

  // Leaving the site: ordinary links, wrappers that lead elsewhere, Google's /goto
  assert.ok(leavesSite('https://news.example/', 'https://shop.example/'));
  assert.ok(!leavesSite('https://news.example/a', 'https://www.news.example/b'));
  assert.ok(leavesSite('https://www.google.com/search?q=x', 'https://www.google.com/url?q=https://shop.example/'));
  assert.ok(leavesSite('https://www.google.com/search?q=x', 'https://www.google.com/goto?url=token'));
  assert.ok(!leavesSite('https://www.google.com/search?q=x', 'https://www.google.com/search?q=y'));

  assert.ok(isGoogleClickLink('https://www.google.com/goto?url=abc'));
  assert.ok(!isGoogleClickLink('https://www.google.com/search?q=goto'));
  assert.ok(isGoogleClickLink('https://www.google.com/aclk?sa=L&ai=x&gclid=y'), 'Google ad link');
  assert.ok(isGoogleClickLink('https://www.googleadservices.com/pagead/aclk?sa=L'), 'Google ad service link');
  assert.ok(!isGoogleClickLink('https://www.google.com/account'), 'other Google pages are not click links');
  assert.ok(leavesSite('https://www.google.com/search?q=x', 'https://www.google.com/aclk?sa=L'), 'an ad link leaves the search site');

  // The bookmark cleaner uses the same list and behaves as before.
  assert.equal(cleanUrl('https://a.example/p?utm_source=x&utm_medium=y&id=3&fbclid=z'), 'https://a.example/p?id=3');
  assert.equal(cleanUrl('https://www.youtube.com/watch?v=1&si=abc'), 'https://www.youtube.com/watch?v=1');
}

function makeCert(dir) {
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=www.google.com',
    '-addext', 'subjectAltName=DNS:www.google.com', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}

app.whenReady().then(async () => {
  try {
    rulesTests();
    console.log('rules: ok');

    let P = 0;
    let G = 0;
    const page = (res, body, headers = {}) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers });
      res.end(`<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`);
    };
    // Every destination reports what its scripts see as document.referrer.
    const dest = (res) =>
      page(res, `<p>dest</p><script>fetch('/report?p=' + encodeURIComponent(location.pathname) + '&ref=' + encodeURIComponent(document.referrer))</script>`);

    const server = http.createServer((req, res) => {
      hits.push({ host: req.headers.host, path: req.url, method: req.method, headers: req.headers });
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/start') {
        return page(res, `
          <a id="cross" href="http://127.0.0.1:${P}/cross?utm_source=x&id=1">cross</a>
          <a id="plain" href="http://127.0.0.1:${P}/plain?id=5">plain</a>
          <a id="same" href="http://localhost:${P}/same?utm_source=x&id=2">same</a>
          <a id="ping" href="http://127.0.0.1:${P}/pinged?id=3" ping="http://127.0.0.1:${P}/beacon">ping</a>
          <a id="bounce" href="http://localhost:${P}/bounce">bounce</a>
          <a id="gurl" href="https://www.google.com:${G}/url?q=${encodeURIComponent(`http://127.0.0.1:${P}/unwrapped?utm_source=x&id=6`)}">gurl</a>
          <a id="goto" href="https://www.google.com:${G}/goto?url=opaque-token">goto</a>
          <form id="post" method="post" action="http://127.0.0.1:${P}/posted?utm_source=x"><input name="a" value="1"></form>`);
      }
      if (url.pathname === '/bounce') {
        res.writeHead(302, { location: `http://127.0.0.1:${P}/bounced?gclid=abc&id=4` });
        return res.end();
      }
      if (url.pathname === '/report' || url.pathname === '/beacon') {
        res.writeHead(204);
        return res.end();
      }
      if (req.method === 'POST') {
        req.resume();
        return req.on('end', () => dest(res));
      }
      return dest(res);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    P = server.address().port;
    // localhost must reach the same server: listen on IPv6 loopback too if it resolves there.
    const server6 = http.createServer((req, res) => server.emit('request', req, res));
    await new Promise((r) => server6.listen(P, '::1', r).on('error', () => r()));

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'webscape-links-cert-'));
    const google = https.createServer(makeCert(tmp), (req, res) => {
      hits.push({ host: 'google', path: req.url, method: req.method, headers: req.headers });
      res.writeHead(302, { location: `http://127.0.0.1:${P}/after-goto`, 'set-cookie': 'NEW=1; Path=/; Secure' });
      res.end();
    });
    await new Promise((r) => google.listen(0, '127.0.0.1', r));
    G = google.address().port;

    const { TabManager } = require('../dist/main/tabs.js');
    const win = new BaseWindow({ show: false, width: 1000, height: 700 });
    const tabs = new TabManager(win, () => ({ x: 0, y: 0, width: 1000, height: 700 }), () => {}, () => {});
    const tab = tabs.create(`http://localhost:${P}/start`);
    const wc = tab.view.webContents;
    const ses = session.fromPartition(tab.partition);
    ses.setCertificateVerifyProc((_req, cb) => cb(0)); // trust the local "google" server
    await ses.cookies.set({ url: `https://www.google.com:${G}/`, name: 'SID', value: 'signed-in', secure: true });

    const start = async () => {
      hits.length = 0;
      // A link to another site flips the tab to a new page (fresh memory); go
      // back to the original page first (a page left behind can't navigate).
      while (tab.index > 0) tabs.goBack(tab);
      await wc.loadURL(`http://localhost:${P}/start`);
    };
    const click = (id) => wc.executeJavaScript(`setTimeout(() => document.getElementById('${id}').click())`, true);
    const report = (p) => wait((h) => h.path.startsWith(`/report?p=${encodeURIComponent(p)}`), `report from ${p}`).then((h) => new URL(h.path, 'http://x').searchParams.get('ref'));

    // Link to another site
    await start();
    await click('cross');
    let hit = await wait((h) => h.path.startsWith('/cross'), '/cross');
    assert.equal(hit.path, '/cross?id=1', 'tracking tag removed');
    assert.equal(hit.headers.referer, undefined, 'no Referer header');
    assert.equal(await report('/cross'), '', 'document.referrer is empty');
    console.log('cross-site link: ok');

    // Link to another site with nothing to clean (so no redirect is involved)
    await start();
    await click('plain');
    hit = await wait((h) => h.path.startsWith('/plain'), '/plain');
    assert.equal(hit.path, '/plain?id=5');
    assert.equal(hit.headers.referer, undefined, 'no Referer header (plain link)');
    assert.equal(await report('/plain'), '', 'document.referrer is empty (plain link)');
    console.log('cross-site link, nothing to clean: ok');

    // A script navigation to another site: the header is dropped even without a click
    await start();
    await wc.executeJavaScript(`location.href = 'http://127.0.0.1:${P}/scripted'`, true);
    hit = await wait((h) => h.path.startsWith('/scripted'), '/scripted');
    assert.equal(hit.headers.referer, undefined, 'no Referer header (script navigation)');
    console.log('script navigation: ok');

    // Link within the site
    await start();
    await click('same');
    hit = await wait((h) => h.path.startsWith('/same'), '/same');
    assert.equal(hit.path, '/same?utm_source=x&id=2', 'same-site parameters kept');
    assert.equal(hit.headers.referer, `http://localhost:${P}/start`, 'same-site referrer kept');
    console.log('same-site link: ok');

    // Server redirect to a tagged URL on another site
    await start();
    await click('bounce');
    hit = await wait((h) => h.path.startsWith('/bounced'), '/bounced');
    assert.equal(hit.path, '/bounced?id=4', 'redirect hop cleaned');
    console.log('redirect hop: ok');

    // <a ping>
    await start();
    await click('ping');
    await wait((h) => h.path.startsWith('/pinged'), '/pinged');
    await sleep(500);
    assert.ok(!hits.some((h) => h.path === '/beacon'), 'ping beacon blocked');
    console.log('ping beacon: ok');

    // google.com/url wrapper
    await start();
    await click('gurl');
    hit = await wait((h) => h.path.startsWith('/unwrapped'), '/unwrapped');
    assert.equal(hit.path, '/unwrapped?id=6', 'unwrapped and cleaned');
    assert.ok(!hits.some((h) => h.host === 'google'), 'google.com/url never requested');
    assert.equal(await report('/unwrapped'), '', 'document.referrer is empty after unwrapping');
    console.log('google.com/url unwrapped: ok');

    // google.com/goto
    await start();
    await click('goto');
    hit = await wait((h) => h.path.startsWith('/after-goto'), '/after-goto');
    assert.equal(hit.headers.referer, undefined, 'no Referer header after /goto');
    assert.equal(await report('/after-goto'), '', 'document.referrer is empty after /goto');
    hit = hits.find((h) => h.host === 'google');
    assert.ok(hit && hit.path.startsWith('/goto'), '/goto was followed');
    assert.equal(hit.headers.cookie, undefined, '/goto sent without Google cookies');
    const cookies = await ses.cookies.get({ url: `https://www.google.com:${G}/` });
    assert.deepEqual(cookies.map((c) => c.name), ['SID'], '/goto could not set cookies');
    console.log('google.com/goto click: ok');

    // /goto loaded in a memory that has Google cookies (not through a click, which
    // would flip to fresh memory): it still goes without them, and can't set any.
    await start();
    hits.length = 0;
    await wc.loadURL(`https://www.google.com:${G}/goto?url=direct-token`).catch(() => {});
    await wait((h) => h.path.startsWith('/after-goto'), '/after-goto (direct)');
    hit = hits.find((h) => h.host === 'google');
    assert.equal(hit.headers.cookie, undefined, '/goto sent without Google cookies (direct)');
    const after = await ses.cookies.get({ url: `https://www.google.com:${G}/` });
    assert.deepEqual(after.map((c) => c.name), ['SID'], '/goto could not set cookies (direct)');
    console.log('google.com/goto without cookies: ok');

    // Form post: untouched
    await start();
    await wc.executeJavaScript(`setTimeout(() => document.getElementById('post').submit())`, true);
    hit = await wait((h) => h.path.startsWith('/posted'), '/posted');
    assert.equal(hit.method, 'POST');
    assert.equal(hit.path, '/posted?utm_source=x', 'form post left alone');
    console.log('form post untouched: ok');

    console.log('LINKS TEST PASSED');
    app.exit(0);
  } catch (err) {
    console.error('LINKS TEST FAILED:', err);
    app.exit(1);
  }
});
