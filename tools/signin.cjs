#!/usr/bin/env node
// Sign-in test: who gets signed in, and whose account this device's notes go to.
// Serves the repo and answers every Supabase request itself with made-up accounts,
// so nothing reaches the live project. Needs Playwright (not vendored; CI installs it):
//   NODE_PATH="$(npm root -g)" node tools/signin.cjs
const { spawn } = require('node:child_process');
const { chromium } = require('playwright');

const PORT = 8791;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' };
const ME = { id: '00000000-0000-4000-8000-00000000000a', email: 'me@example.com' };
const OTHER = { id: '00000000-0000-4000-8000-00000000000b', email: 'other@example.com' };
const CODE = '123456';
const NOTE = 'PSA.23.1';
const MY_PROGRESS = { start: '2026-09-01', onboarded: true, read: { 1: '2026-09-02' }, marks: { [NOTE]: { i: 1, at: '2026-09-02', t: 'leb', n: 'my note' } } };

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const seconds = () => Math.floor(Date.now() / 1000);
const token = (u) => `${b64({ alg: 'none' })}.${b64({ sub: u.id, email: u.email, exp: seconds() + 3600 })}.x`;
const authUser = (u) => ({ ...u, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' });
const session = (u) => ({ access_token: token(u), refresh_token: `refresh-${u.email}`, expires_in: 3600, expires_at: seconds() + 3600, token_type: 'bearer', user: authUser(u) });
// Where the emailed link lands.
const linkFor = (u) => `${ORIGIN}/#${new URLSearchParams({ access_token: token(u), refresh_token: 'r', expires_in: 3600, expires_at: seconds() + 3600, token_type: 'bearer', type: 'magiclink' })}`;

// One browser profile, with its own fake server.
async function profile(browser, problems, name) {
  const rows = {};
  let tick = 0;
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await context.route((url) => url.origin !== ORIGIN, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (!url.hostname.endsWith('.supabase.co')) return route.abort();
    const reply = (body, status = 200) => route.fulfill({ status, headers: CORS, contentType: 'application/json', body: JSON.stringify(body) });
    if (req.method() === 'OPTIONS') return reply({});
    const sub = (() => { try { return JSON.parse(Buffer.from(req.headers().authorization.split('.')[1], 'base64url')).sub; } catch { return null; } })();
    const who = [ME, OTHER].find((u) => u.id === sub);
    if (url.pathname === '/auth/v1/user') return who ? reply(authUser(who)) : reply({}, 401);
    if (url.pathname === '/auth/v1/verify') {
      const { email, token: code } = req.postDataJSON();
      return code === CODE ? reply(session([ME, OTHER].find((u) => u.email === email))) : reply({ error_code: 'otp_expired' }, 403);
    }
    if (url.pathname === '/rest/v1/progress' && who) {
      if (req.method() === 'POST') {
        rows[who.email] = { data: req.postDataJSON().data, updated_at: new Date(Date.UTC(2026, 11, 1, 0, 0, ++tick)).toISOString() };
        return reply({ updated_at: rows[who.email].updated_at });
      }
      return reply(rows[who.email] ? [rows[who.email]] : []);
    }
    return reply({});
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', (err) => problems.push(`${name}: page error: ${err.message}`));
  page.on('console', (msg) => { if (/Content Security Policy/.test(msg.text())) problems.push(`${name}: ${msg.text()}`); });
  await page.goto(ORIGIN);
  await page.evaluate((s) => localStorage.setItem('daily-reading:v1', JSON.stringify(s)), MY_PROGRESS);
  await page.reload();
  const p = {
    page, rows, context,
    email: () => page.evaluate(() => window.currentUserEmail()),
    // A new load, as from tapping a link in an email (changing only the #hash wouldn't reload).
    async follow(url) { await page.goto('about:blank'); await page.goto(url); await p.settle(); },
    settle: () => page.waitForTimeout(1500), // sync is debounced by 800 ms
    async ask(u) {
      await page.click('#account-btn');
      await page.fill('#sync-email-input', u.email);
      await page.click('#sync-send');
      await page.locator('#sync-paste').waitFor();
    },
    async signIn(u) {
      await p.ask(u);
      await page.fill('#sync-code-input', CODE); // submits itself at 6 digits
      await page.locator('#sync-signed-in').waitFor();
      await p.settle();
    },
    async switchTo(u) {
      await page.click('#sync-signout');
      await page.locator('#sync-signed-out').waitFor();
      await page.click('#account-close');
      await p.signIn(u);
      await page.locator('#switch-guard[open]').waitFor();
    },
    hasNote: () => page.evaluate((k) => Boolean(JSON.parse(localStorage.getItem('daily-reading:v1')).marks[k]), NOTE),
  };
  return p;
}

const must = (ok, what) => { if (!ok) throw new Error(what); };
const sent = (p, u) => Boolean(p.rows[u.email]?.data.marks[NOTE]);

const tests = {
  async 'link asked for in this browser signs in and syncs'(p) {
    await p.ask(ME);
    await p.follow(linkFor(ME));
    must(await p.email() === ME.email, 'not signed in');
    must(sent(p, ME), 'not synced');
  },
  async 'link this browser never asked for is refused, signed out'(p) {
    await p.follow(linkFor(OTHER));
    must(await p.email() === null, 'signed in');
    must(!p.rows[OTHER.email], 'progress was sent');
    must(!(await p.page.evaluate(() => location.hash)), 'token left in the address bar');
    must(/different browser or app/.test(await p.page.locator('#sync-message').innerText()), 'no explanation');
  },
  async 'link this browser never asked for is refused, signed in'(p) {
    await p.signIn(ME);
    await p.follow(linkFor(OTHER));
    must(await p.email() === ME.email, 'account changed');
    must(!p.rows[OTHER.email], 'progress was sent');
  },
  async 'code signs in and syncs'(p) {
    await p.signIn(ME);
    must(sent(p, ME), 'not synced');
  },
  async 'another account: nothing is sent before choosing, Don\'t add keeps it out'(p) {
    await p.signIn(ME);
    await p.switchTo(OTHER);
    must(!p.rows[OTHER.email], 'progress was sent before choosing');
    const width = await p.page.locator('#switch-guard').evaluate((d) => d.scrollWidth - d.clientWidth);
    must(width <= 0, 'dialog scrolls sideways at 390px');
    if (process.env.SHOTS) await p.page.screenshot({ path: `${process.env.SHOTS}/switch-guard.png` });
    await p.page.click('#switch-guard-replace');
    await p.settle();
    must(!sent(p, OTHER) && !(await p.hasNote()), 'the note moved');
    must(sent(p, ME), 'the first account lost its note');
  },
  async 'another account: Add them merges'(p) {
    await p.signIn(ME);
    await p.switchTo(OTHER);
    await p.page.click('#switch-guard-add');
    await p.settle();
    must(sent(p, OTHER), 'not merged');
  },
  async 'another account: Esc signs out and leaves the device as it was'(p) {
    await p.signIn(ME);
    await p.switchTo(OTHER);
    await p.page.keyboard.press('Escape');
    await p.settle();
    must(await p.email() === null, 'still signed in');
    must(!p.rows[OTHER.email] && await p.hasNote(), 'the note moved');
  },
};

(async () => {
  const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], { stdio: 'ignore' });
  const problems = [];
  try {
    for (let i = 0; i < 50 && !(await fetch(ORIGIN).then((r) => r.ok, () => false)); i++) await new Promise((r) => setTimeout(r, 100));
    const browser = await chromium.launch();
    await Promise.all(Object.entries(tests).map(async ([name, test]) => {
      try {
        const p = await profile(browser, problems, name);
        await test(p);
        await p.context.close();
      } catch (err) {
        problems.push(`${name}: ${err.message.split('\n')[0]}`);
      }
    }));
    await browser.close();
  } catch (err) {
    problems.push(err.message);
  } finally {
    server.kill();
  }
  if (problems.length) {
    console.error(problems.map((p) => `✗ ${p}`).join('\n'));
    process.exit(1);
  }
  console.log(`✓ ${Object.keys(tests).length} sign-in tests passed`);
})();
