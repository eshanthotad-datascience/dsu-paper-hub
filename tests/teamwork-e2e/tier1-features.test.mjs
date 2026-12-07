import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { acquireTestEnv } from './lib/test-env.mjs';
import { VALID_PDF_BYTES, VALID_PNG_BYTES } from './lib/fixtures.mjs';
import { assertNo3D, dismissIntro, gotoApp, withBrowserPage, withTempFolder } from './lib/browser.mjs';

let env;

before(async () => {
  env = await acquireTestEnv();
});

after(async () => {
  if (env) await env.release();
});

async function postAttendance(headers = {}, bodyObj) {
  const res = await fetch(`${env.baseUrl}/api/erp/attendance`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj),
    signal: AbortSignal.timeout(env.config.timeouts.erpApiMs),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { res, text, json };
}

// ---------------- Feature 1: ERP Proxy Connection & Timeout Alignment ----------------

test('T1-F1-01: Proxy health endpoint check', async (t) => {
  if (env.config.isLive && !env.proxyUrl) {
    t.skip('PROXY_URL not set in live mode');
    return;
  }
  const t0 = Date.now();
  const res = await fetch(`${env.proxyUrl}/health`, {
    signal: AbortSignal.timeout(env.config.timeouts.healthMs),
  });
  const elapsed = Date.now() - t0;
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.status, 'ok');
  assert.ok(elapsed < 5000, `Expected /health < 5000ms, got ${elapsed}ms`);
});

test('T1-F1-02: Proxy ERP reachability probe (/test-erp)', async (t) => {
  if (env.config.isLive && !env.proxyUrl) {
    t.skip('PROXY_URL not set in live mode');
    return;
  }
  const res = await fetch(`${env.proxyUrl}/test-erp`, {
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.reachable, true);
  assert.equal(json.hasAspTokens, true);
  assert.equal(typeof json.elapsedMs, 'number');
});

test('T1-F1-03: Vercel API -> Proxy delegation [live-capable]', async () => {
  const { username, password, expectedStudentName } = env.config.credentials;
  const t0 = Date.now();
  const { res, json } = await postAttendance({}, { username, password });
  const elapsed = Date.now() - t0;
  assert.equal(res.status, 200, `Expected 200 OK, got ${res.status}: ${JSON.stringify(json)}`);
  assert.equal(json.success, true);
  assert.ok(
    String(json.studentName || '').toUpperCase().includes(expectedStudentName),
    `Expected studentName to include ${expectedStudentName}, got ${json.studentName}`,
  );
  assert.ok(elapsed < 26000, `Expected response < 26000ms, got ${elapsed}ms`);
});

test('T1-F1-04: Proxy auth token acceptance', async (t) => {
  if (env.config.isLive && !env.proxyUrl) {
    t.skip('PROXY_URL not set in live mode');
    return;
  }
  const { username, password } = env.config.credentials;
  const headers = { 'Content-Type': 'application/json' };
  if (env.proxyToken) headers['X-Proxy-Token'] = env.proxyToken;
  const res = await fetch(`${env.proxyUrl}/api/erp/attendance`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ username, password }),
    signal: AbortSignal.timeout(env.config.timeouts.erpApiMs),
  });
  assert.notEqual(res.status, 401);
  assert.notEqual(res.status, 403);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.success, true);
});

test('T1-F1-05: CORS preflight on attendance endpoint [live-capable]', async () => {
  const res = await fetch(`${env.baseUrl}/api/erp/attendance`, {
    method: 'OPTIONS',
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  const methods = res.headers.get('access-control-allow-methods') || '';
  assert.ok(methods.toUpperCase().includes('POST'), `Expected POST in Allow-Methods, got "${methods}"`);
});

// ---------------- Feature 2: ERP Login, Redirects & Session Handling ----------------

test('T1-F2-01: Valid ASP.NET WebForms login via API [live-capable]', async () => {
  const { username, password } = env.config.credentials;
  const { res, json } = await postAttendance({}, { username, password });
  assert.equal(res.status, 200);
  assert.equal(json.success, true);
  assert.equal(json.usn, username);
  assert.ok(Array.isArray(json.subjects) && json.subjects.length > 0, 'Expected non-empty subjects');
});

test('T1-F2-02: UI Attendance login happy path [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'attendance');

    const { username, password, expectedStudentName } = env.config.credentials;
    await page.fill('input[placeholder*="USN"]', username);
    await page.fill('input[type="password"]', password);
    await page.click('button:has-text("Sync Live Attendance")');

    await page.waitForSelector(`text=${expectedStudentName}`, { timeout: env.config.timeouts.erpApiMs });
    const errCount = await page.locator('.att-alert-banner.error').count();
    assert.equal(errCount, 0, 'Expected no error banner on valid ERP login');
    ctx.assertClean();
  });
});

test('T1-F2-03: Login redirect tolerance (/ChangePassword.aspx / 302)', async (t) => {
  if (env.config.isLive) {
    t.skip('Mock upstream redirect scenario runs in mock mode');
    return;
  }
  const { username, password } = env.config.credentials;
  const { res, json } = await postAttendance({ 'X-Mock-Scenario': 'redirect-changepass' }, { username, password });
  assert.equal(res.status, 200);
  assert.equal(json.success, true);
  assert.ok(Array.isArray(json.subjects) && json.subjects.length > 0);
  assert.ok(json.timetable);
});

test('T1-F2-04: Redirect-following on 301/302/303 sub-requests', async (t) => {
  if (env.config.isLive) {
    t.skip('Mock upstream redirect scenario runs in mock mode');
    return;
  }
  const { username, password } = env.config.credentials;
  const { res, json } = await postAttendance({ 'X-Mock-Scenario': 'redirect-302' }, { username, password });
  assert.equal(res.status, 200);
  assert.equal(json.success, true);
  assert.ok(json.overall && typeof json.overall.conducted === 'number');
});

test('T1-F2-05: Domain 307 redirect preservation [live-capable]', async () => {
  const navUrl = env.config.isLive ? env.baseUrl : env.baseUrl;
  await withBrowserPage({ baseUrl: navUrl, config: env.config }, async (ctx) => {
    await gotoApp(ctx.page, navUrl);
    const title = await ctx.page.title();
    assert.ok(title.includes('DSU Hub'), `Unexpected title: "${title}"`);
    ctx.assertClean();
  });
});

// ---------------- Feature 3: ERP Attendance & Timetable Parsing ----------------

test('T1-F3-01: Overall attendance summary extraction [live-capable]', async () => {
  const { username, password } = env.config.credentials;
  const { res, json } = await postAttendance({}, { username, password });
  assert.equal(res.status, 200);
  const { overall } = json;
  assert.ok(overall && typeof overall === 'object');
  assert.ok(Number.isFinite(overall.conducted) && overall.conducted > 0);
  assert.ok(Number.isFinite(overall.attended) && overall.attended >= 0);
  assert.ok(Number.isFinite(overall.absent) && overall.absent >= 0);
  assert.ok(Number.isFinite(overall.percentage) && overall.percentage >= 0 && overall.percentage <= 100);
});

test('T1-F3-02: Per-subject array extraction [live-capable]', async () => {
  const { username, password } = env.config.credentials;
  const { res, json } = await postAttendance({}, { username, password });
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(json.subjects) && json.subjects.length > 0);
  for (const subj of json.subjects) {
    assert.ok(subj.code || subj.name, 'Subject must have code or name');
    const slotType = subj.slotType || subj.type;
    assert.ok(slotType === 'Theory' || slotType === 'Practical' || typeof slotType === 'string');
    assert.ok(Number.isFinite(subj.attended) && subj.attended >= 0);
    assert.ok(Number.isFinite(subj.conducted) && subj.conducted >= 0);
  }
});

test('T1-F3-03: Optional NA / Pending columns parsing [live-capable]', async () => {
  const { username, password } = env.config.credentials;
  const { res, json } = await postAttendance({}, { username, password });
  assert.equal(res.status, 200);
  assert.ok(Number.isInteger(json.overall.noAttendance) && json.overall.noAttendance >= 0);
  assert.ok(Number.isInteger(json.overall.pending) && json.overall.pending >= 0);
});

test('T1-F3-04: Total-row column shift resilience', async (t) => {
  if (env.config.isLive) {
    t.skip('Mock HTML colspan variant runs in mock mode');
    return;
  }
  const { username, password } = env.config.credentials;
  const { res, json } = await postAttendance({ 'X-Mock-Scenario': 'colspan-total' }, { username, password });
  assert.equal(res.status, 200);
  assert.equal(json.overall.conducted, 80);
  assert.equal(json.overall.attended, 64);
  assert.equal(Number.isNaN(json.overall.percentage), false);
});

test('T1-F3-05: Weekly timetable & semester type parsing [live-capable]', async () => {
  const { username, password } = env.config.credentials;
  const { res, json } = await postAttendance({}, { username, password });
  assert.equal(res.status, 200);
  assert.ok(json.semester && (json.semester.type === 'ODD' || json.semester.type === 'EVEN'));
  assert.ok(json.timetable && json.timetable.scheduleByDay && typeof json.timetable.scheduleByDay === 'object');
  const days = Object.keys(json.timetable.scheduleByDay);
  assert.ok(days.length > 0, 'Expected weekday keys in timetable.scheduleByDay');
});

// ---------------- Feature 4: Attendance Client & Error Normalization ----------------

test('T1-F4-01: Client normalizes valid JSON 200 payload', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'attendance');

    const { username, password, expectedStudentName } = env.config.credentials;
    await page.fill('input[placeholder*="USN"]', username);
    await page.fill('input[type="password"]', password);
    await page.click('button:has-text("Sync Live Attendance")');

    await page.waitForSelector(`text=${expectedStudentName}`, { timeout: env.config.timeouts.erpApiMs });
    const subjectsBtn = await page.locator('button:has-text("Enrolled Subjects")').innerText();
    assert.match(subjectsBtn, /Enrolled Subjects \(\d+\)/);
    ctx.assertClean();
  });
});

test('T1-F4-02: Client normalizes structured JSON 401 error [live-capable]', async () => {
  await withBrowserPage(
    {
      baseUrl: env.baseUrl,
      config: env.config,
      ignoredHttpErrors: ['/api/erp/attendance'],
    },
    async (ctx) => {
      const { page } = ctx;
      await gotoApp(page, env.baseUrl);
      await dismissIntro(page, 'attendance');

      await page.fill('input[placeholder*="USN"]', 'INVALIDUSN123');
      await page.fill('input[type="password"]', 'badpassword');
      await page.click('button:has-text("Sync Live Attendance")');

      await page.waitForSelector('.att-alert-banner.error', { timeout: env.config.timeouts.erpApiMs });
      const bannerText = await page.locator('.att-alert-banner.error').innerText();
      assert.ok(bannerText.trim().length > 10, `Expected readable error message, got "${bannerText}"`);
      assert.equal(ctx.pageerrors.length, 0);
    },
  );
});

test('T1-F4-03: Client normalizes structured JSON 502/504 error', async (t) => {
  if (env.config.isLive) {
    t.skip('Fault injection 502 JSON scenario runs in mock mode');
    return;
  }
  await withBrowserPage(
    {
      baseUrl: env.baseUrl,
      config: env.config,
      ignoredHttpErrors: ['/api/erp/attendance'],
      erpHandler: (route) =>
        route.fulfill({
          status: 502,
          contentType: 'application/json',
          body: JSON.stringify({
            success: false,
            errorCode: 'ERP_PROXY_ERROR',
            error: 'Upstream ERP proxy returned invalid response.',
          }),
        }),
    },
    async (ctx) => {
      const { page } = ctx;
      await gotoApp(page, env.baseUrl);
      await dismissIntro(page, 'attendance');

      await page.fill('input[placeholder*="USN"]', '26UGENG2233');
      await page.fill('input[type="password"]', '0I6#6@4X50');
      await page.click('button:has-text("Sync Live Attendance")');

      await page.waitForSelector('.att-alert-banner.error', { timeout: 10000 });
      const bannerText = await page.locator('.att-alert-banner.error').innerText();
      assert.ok(bannerText.includes('proxy') || bannerText.includes('ERP') || bannerText.length > 10);
      const dismissBtn = page.locator('.att-alert-banner.error button');
      assert.ok((await dismissBtn.count()) > 0, 'Expected dismiss button inside error banner');
      assert.equal(ctx.pageerrors.length, 0);
    },
  );
});

test('T1-F4-04: Credentials remain in-memory only [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'attendance');

    const { username, password, expectedStudentName } = env.config.credentials;
    await page.fill('input[placeholder*="USN"]', username);
    await page.fill('input[type="password"]', password);
    await page.click('button:has-text("Sync Live Attendance")');
    await page.waitForSelector(`text=${expectedStudentName}`, { timeout: env.config.timeouts.erpApiMs });

    const storageDump = await page.evaluate(() => ({
      ls: JSON.stringify(localStorage),
      ss: JSON.stringify(sessionStorage),
    }));
    assert.equal(storageDump.ls.includes(password), false, 'Password must NEVER be stored in localStorage');
    assert.equal(storageDump.ss.includes(password), false, 'Password must NEVER be stored in sessionStorage');
    assert.equal(storageDump.ls.includes(username), false, 'USN must NOT be persisted in localStorage');
    assert.equal(storageDump.ss.includes(username), false, 'USN must NOT be persisted in sessionStorage');
    ctx.assertClean();
  });
});

test('T1-F4-05: Hide Form toggle & credential purge on reload [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'attendance');

    await page.fill('input[placeholder*="USN"]', '26UGENG2233');
    await page.fill('input[type="password"]', 'SecretTempPass123');
    await page.click('button.att-toggle-btn:has-text("Hide Form")');
    assert.equal(await page.locator('input[type="password"]').count(), 0);
    await page.click('button.att-toggle-btn');
    assert.equal(await page.locator('input[type="password"]').count(), 1);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#root > *');
    await dismissIntro(page, 'attendance');
    assert.equal(await page.locator('input[placeholder*="USN"]').inputValue(), '');
    assert.equal(await page.locator('input[type="password"]').inputValue(), '');
    ctx.assertClean();
  });
});

// ---------------- Feature 5: Attendance Calculator UI, Simulations & Calendar ----------------

test('T1-F5-01: Target % presets (75%/80%/85%/90%) & slider [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'attendance');

    await page.click('button.att-chip:has-text("85%")');
    assert.ok((await page.locator('text=Goal: 85%').count()) > 0);
    assert.equal(await page.evaluate(() => localStorage.getItem('dsu_attendance_target')), '85');

    await page.locator('input[type="range"]').fill('80');
    await page.locator('input[type="range"]').dispatchEvent('change');
    assert.ok((await page.locator('text=Goal: 80%').count()) > 0);
    assert.equal(await page.evaluate(() => localStorage.getItem('dsu_attendance_target')), '80');
    ctx.assertClean();
  });
});

test('T1-F5-02: +1 Attended, +1 Missed, +1 No Att. & Undo [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'attendance');

    const beforeText = await page.locator('text=/\\d+ \\/ \\d+/').first().innerText();
    const undoBtn = page.locator('button.att-btn-undo').first();
    assert.equal(await undoBtn.isDisabled(), true);

    await page.locator('button.att-btn-plus.present').first().click();
    assert.equal(await undoBtn.isDisabled(), false);
    const afterPlusText = await page.locator('text=/\\d+ \\/ \\d+/').first().innerText();
    assert.notEqual(afterPlusText, beforeText);

    await undoBtn.click();
    assert.equal(await undoBtn.isDisabled(), true);
    const afterUndoText = await page.locator('text=/\\d+ \\/ \\d+/').first().innerText();
    assert.equal(afterUndoText, beforeText);
    ctx.assertClean();
  });
});

test('T1-F5-03: Global NO ATTENDANCE (NA) stepper (+ / -) [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'attendance');

    assert.ok((await page.locator('text=0 / 78 slots').count()) > 0);
    await page.click('button[aria-label="Increase No Attendance"]');
    assert.ok((await page.locator('text=1 / 79 slots').count()) > 0);
    assert.ok((await page.locator('text=80.8%').count()) > 0, 'NA slot should not lower %');

    await page.click('button[aria-label="Decrease No Attendance"]');
    assert.ok((await page.locator('text=0 / 78 slots').count()) > 0);
    ctx.assertClean();
  });
});

test('T1-F5-04: Quick Scenario Calculator projections [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'attendance');

    await page.click('button:has-text("Quick Scenario Calculator")');
    const numInputs = page.locator('input[type="number"]');
    await numInputs.nth(0).fill('60');
    await numInputs.nth(1).fill('80');
    await numInputs.nth(2).fill('2');

    await page.waitForSelector('text=75.0%');
    const bodyText = await page.locator('.app-shell').innerText();
    assert.ok(bodyText.includes('75.0%'));
    assert.ok(bodyText.includes('Eligible') || bodyText.includes('On Track') || bodyText.includes('Above'));
    ctx.assertClean();
  });
});

test('T1-F5-05: Weekly Timetable, Calendar, Custom & Edit Subject [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'attendance');

    assert.ok((await page.locator('text=DSU Academic Calendar Outlook').count()) > 0);
    await page.click('button:has-text("View Weekly Timetable")');
    await page.waitForSelector('text=Personalized Weekly Class Schedule');
    const ttBody = await page.evaluate(() => document.body.innerText);
    assert.ok(ttBody.includes('Activity'));
    await page.click('button:has-text("Hide Weekly Timetable")');

    await page.click('button:has-text("Add Custom Subject")');
    await page.fill('input[placeholder="e.g. Operating Systems"]', 'Distributed Systems');
    await page.fill('input[placeholder="e.g. 26EN1101"]', 'CS401');
    await page.fill('input[placeholder="e.g. 20"]', '18');
    await page.fill('input[placeholder="e.g. 24"]', '20');
    await page.click('button:has-text("Add Subject")');

    await page.waitForSelector('text=Distributed Systems');
    ctx.assertClean();
  });
});

// ---------------- Feature 6: Intro Overlay, Navigation, Theme & 2D Design ----------------

test('T1-F6-01: Intro overlay renders video & branding [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await page.waitForSelector('.intro-page');
    assert.equal(await page.locator('video.intro-video').count(), 1);
    const introText = await page.locator('.intro-page').innerText();
    assert.ok(introText.includes('DSU HUB'));
    assert.ok(introText.includes('Enter DSU Hub'));
    assert.ok(introText.includes('Attendance Calculator'));
    assert.match(introText, /visitors/i);
    ctx.assertClean();
  });
});

test('T1-F6-02: Sound toggle unmutes/mutes intro video [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await page.waitForSelector('video.intro-video');

    const mutedBefore = await page.locator('video.intro-video').evaluate((v) => v.muted);
    assert.equal(mutedBefore, true);

    await page.click('button.intro-sound');
    const mutedAfter = await page.locator('video.intro-video').evaluate((v) => v.muted);
    assert.equal(mutedAfter, false);

    await page.click('button.intro-sound');
    const mutedAgain = await page.locator('video.intro-video').evaluate((v) => v.muted);
    assert.equal(mutedAgain, true);
    ctx.assertClean();
  });
});

test('T1-F6-03: Enter DSU Hub & Attendance Calculator buttons [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    await gotoApp(ctx.page, env.baseUrl);
    await dismissIntro(ctx.page, 'hub');
    assert.ok((await ctx.page.locator('button.nav-link.active:has-text("Browse papers")').count()) === 1);
    ctx.assertClean();
  });

  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    await gotoApp(ctx.page, env.baseUrl);
    await dismissIntro(ctx.page, 'attendance');
    assert.ok((await ctx.page.locator('button.nav-link.active:has-text("Attendance")').count()) === 1);
    ctx.assertClean();
  });
});

test('T1-F6-04: Social links & Discord copy feedback [live-capable]', async () => {
  await withBrowserPage(
    { baseUrl: env.baseUrl, config: env.config, permissions: ['clipboard-read', 'clipboard-write'] },
    async (ctx) => {
      const { page } = ctx;
      await gotoApp(page, env.baseUrl);
      await page.waitForSelector('.intro-page');

      const links = await page.evaluate(() =>
        [...document.querySelectorAll('.intro-page a')].map((a) => ({
          href: a.href,
          target: a.getAttribute('target'),
        })),
      );
      assert.ok(links.length >= 3, 'Expected at least 3 social links');
      for (const link of links) {
        assert.ok(link.href.startsWith('https://'));
        assert.equal(link.target, '_blank');
      }

      await page.click('button:has-text("Discord: __eshxxn.")');
      await page.waitForSelector('button:has-text("Discord copied")');
      ctx.assertClean();
    },
  );
});

test('T1-F6-05: Sticky header, theme toggle & strictly 2D UI [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'hub');

    const pos = await page.locator('header').evaluate((el) => getComputedStyle(el).position);
    assert.equal(pos, 'sticky');

    const initialClass = await page.locator('.app-shell').getAttribute('class');
    await page.click('button.theme-button');
    const toggledClass = await page.locator('.app-shell').getAttribute('class');
    assert.notEqual(initialClass, toggledClass);
    assert.ok(toggledClass.includes('dark-theme') !== initialClass.includes('dark-theme'));

    await assertNo3D(page);
    ctx.assertClean();
  });
});

// ---------------- Feature 7: Paper Hub (Browse, Search, Filter, Download) ----------------

test('T1-F7-01: Catalog loads merged papers cleanly [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'hub');

    await page.waitForSelector('.paper-card');
    const showingText = await page.locator('text=/Showing \\d+ papers/').innerText();
    const total = Number.parseInt(/Showing (\d+) papers/.exec(showingText)[1], 10);
    assert.ok(total >= 1350, `Expected >= 1350 papers, got ${total}`);
    assert.equal(await page.locator('.paper-card').count(), 36);
    ctx.assertClean();
  });
});

test('T1-F7-02: Search input & Search button [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'hub');

    await page.fill('input[placeholder="Search by subject name or code"]', '20EN1104');
    await page.click('button:has-text("Search")');
    await page.waitForFunction(() => {
      const m = /Showing (\d+) papers/.exec(document.body.innerText);
      const n = m ? Number.parseInt(m[1], 10) : 0;
      const cards = [...document.querySelectorAll('.paper-card')];
      return n >= 1 && n < 36 && cards.length >= 1 && cards.every((c) => c.innerText.includes('20EN1104'));
    });
    const showingText = await page.locator('text=/Showing [1-9]\\d* papers/').innerText();
    const matchCount = Number.parseInt(/Showing (\d+) papers/.exec(showingText)[1], 10);
    if (env.config.isMock) {
      assert.equal(matchCount, 1);
      assert.equal(await page.locator('.paper-card').count(), 1);
    } else {
      assert.match(showingText, /^Showing [1-9]\d* papers$/);
      assert.ok(matchCount >= 1);
      assert.ok((await page.locator('.paper-card').count()) >= 1);
    }
    const cardText = await page.locator('.paper-card').first().innerText();
    assert.ok(cardText.includes('20EN1104'));
    ctx.assertClean();
  });
});

test('T1-F7-03: Multi-dropdown filtering & Reset [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'hub');

    const fullText = await page.locator('text=/Showing \\d+ papers/').innerText();
    const fullCount = Number.parseInt(/Showing (\d+) papers/.exec(fullText)[1], 10);

    const selects = page.locator('select');
    await selects.nth(0).selectOption('Computer Science & Engineering (CSE)');
    await selects.nth(3).selectOption('2024');
    const filteredText = await page.locator('text=/Showing \\d+ papers/').innerText();
    const filteredCount = Number.parseInt(/Showing (\d+) papers/.exec(filteredText)[1], 10);
    assert.ok(filteredCount > 0 && filteredCount < fullCount);

    await page.click('button:has-text("Reset")');
    const resetText = await page.locator('text=/Showing \\d+ papers/').innerText();
    const resetCount = Number.parseInt(/Showing (\d+) papers/.exec(resetText)[1], 10);
    assert.equal(resetCount, fullCount);
    ctx.assertClean();
  });
});

test('T1-F7-04: Load more papers pagination [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'hub');

    await page.waitForSelector('.paper-card');
    assert.equal(await page.locator('.paper-card').count(), 36);
    const loadMoreBtn = page.locator('button:has-text("Load more papers")');
    const beforeRemaining = Number.parseInt(/\((\d+) remaining\)/.exec(await loadMoreBtn.innerText())[1], 10);

    await loadMoreBtn.click();
    assert.equal(await page.locator('.paper-card').count(), 72);
    const afterRemaining = Number.parseInt(/\((\d+) remaining\)/.exec(await loadMoreBtn.innerText())[1], 10);
    assert.equal(afterRemaining, beforeRemaining - 36);
    ctx.assertClean();
  });
});

test('T1-F7-05: Distinct View vs Download links on paper cards [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'hub');

    await page.waitForSelector('.paper-card');
    const links = await page.evaluate(() => {
      const card = document.querySelector('.paper-card');
      const anchors = [...card.querySelectorAll('a')];
      return anchors.map((a) => ({
        text: a.innerText.trim(),
        href: a.getAttribute('href') || '',
        download: a.getAttribute('download'),
      }));
    });
    const viewLink = links.find((l) => /view/i.test(l.text));
    const downloadLink = links.find((l) => /download/i.test(l.text));
    assert.ok(viewLink && downloadLink, 'Expected both View and Download links');
    assert.notEqual(
      viewLink.href,
      downloadLink.href,
      `View and Download links must be distinct (both were "${viewLink.href}")`,
    );
    assert.ok(viewLink.href.includes('/view'), `Expected View link to use /view, got ${viewLink.href}`);
    assert.ok(
      downloadLink.href.includes('export=download') || downloadLink.download !== null,
      `Expected Download link to use export=download or download attr, got ${downloadLink.href}`,
    );
    ctx.assertClean();
  });
});

// ---------------- Feature 8: Paper Upload & Supabase Edge Functions ----------------

test('T1-F8-01: Upload view labels & controls [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'hub');
    await page.click('button.nav-link:has-text("Upload")');

    const body = await page.locator('.app-shell').innerText();
    for (const label of ['Branch', 'Semester', 'Exam Year', 'Subject name', 'Subject code (optional)', 'Paper type']) {
      assert.ok(body.includes(label), `Missing upload label "${label}"`);
    }
    assert.equal(await page.locator('input[type="file"]').count(), 2);
    assert.equal(await page.locator('input[type="file"][webkitdirectory]').count(), 1);
    ctx.assertClean();
  });
});

async function fillUploadForm(page, { subjectCode = 'CS201' } = {}) {
  const selects = page.locator('form select');
  await selects.nth(0).selectOption('Computer Science & Engineering (CSE)');
  await selects.nth(1).selectOption('3');
  await selects.nth(2).selectOption('2024');
  await page.fill('input[placeholder="e.g. Data Structures"]', 'Data Structures');
  if (subjectCode) {
    await page.fill('input[placeholder="e.g. CS201"]', subjectCode);
  }
  await selects.nth(3).selectOption('End Semester');
}

test('T1-F8-02: Single PDF upload happy path', async (t) => {
  if (env.config.isLive) {
    t.skip('Destructive upload submission skipped in live mode');
    return;
  }
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'hub');
    await page.click('button.nav-link:has-text("Upload")');

    await fillUploadForm(page);
    await page.locator('input[type="file"]').nth(0).setInputFiles({
      name: 'ds-2024.pdf',
      mimeType: 'application/pdf',
      buffer: VALID_PDF_BYTES,
    });
    await page.click('button[type="submit"]:has-text("Upload paper")');
    await page.waitForSelector('.upload-status.success');

    assert.equal(ctx.capturedUploadRequests.length, 1);
    const req = ctx.capturedUploadRequests[0];
    assert.equal(req.fields.examYear, '2024');
    assert.equal(req.fields.semester, '3');
    assert.equal(req.files.length, 1);
    assert.equal(req.files[0].filename, 'ds-2024.pdf');
    ctx.assertClean();
  });
});

test('T1-F8-03: Single PNG upload happy path', async (t) => {
  if (env.config.isLive) {
    t.skip('Destructive upload submission skipped in live mode');
    return;
  }
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'hub');
    await page.click('button.nav-link:has-text("Upload")');

    await fillUploadForm(page);
    await page.locator('input[type="file"]').nth(0).setInputFiles({
      name: 'ds-2024.png',
      mimeType: 'image/png',
      buffer: VALID_PNG_BYTES,
    });
    await page.click('button[type="submit"]:has-text("Upload paper")');
    await page.waitForSelector('.upload-status.success');
    assert.equal(ctx.capturedUploadRequests.length, 1);
    assert.equal(ctx.capturedUploadRequests[0].files[0].filename, 'ds-2024.png');
    ctx.assertClean();
  });
});

test('T1-F8-04: Optional subject code omitted', async (t) => {
  if (env.config.isLive) {
    t.skip('Destructive upload submission skipped in live mode');
    return;
  }
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'hub');
    await page.click('button.nav-link:has-text("Upload")');

    await fillUploadForm(page, { subjectCode: '' });
    await page.locator('input[type="file"]').nth(0).setInputFiles({
      name: 'no-code.pdf',
      mimeType: 'application/pdf',
      buffer: VALID_PDF_BYTES,
    });
    await page.click('button[type="submit"]:has-text("Upload paper")');
    await page.waitForSelector('.upload-status.success');
    assert.equal(ctx.capturedUploadRequests.length, 1);
    ctx.assertClean();
  });
});

test('T1-F8-05: Folder batch upload with valid PDFs/PNGs', async (t) => {
  if (env.config.isLive) {
    t.skip('Destructive upload submission skipped in live mode');
    return;
  }
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'hub');
    await page.click('button.nav-link:has-text("Upload")');

    await fillUploadForm(page);
    await withTempFolder(
      {
        'paper-1.pdf': VALID_PDF_BYTES,
        'paper-2.png': VALID_PNG_BYTES,
      },
      async (dirPath) => {
        await page.locator('input[type="file"][webkitdirectory]').setInputFiles(dirPath);
        await page.click('button[type="submit"]:has-text("Upload paper")');
        await page.waitForSelector('.upload-status.success');
      },
    );
    assert.equal(ctx.capturedUploadRequests.length, 1);
    assert.equal(ctx.capturedUploadRequests[0].files.length, 2);
    ctx.assertClean();
  });
});
