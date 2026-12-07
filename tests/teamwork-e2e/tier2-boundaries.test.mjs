import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { acquireTestEnv } from './lib/test-env.mjs';
import { VALID_PDF_BYTES } from './lib/fixtures.mjs';
import {
  assertElementsContrast,
  assertNo3D,
  contrastRatio,
  dismissIntro,
  getElementContrast,
  gotoApp,
  parseRgba,
  withBrowserPage,
  withTempFolder,
} from './lib/browser.mjs';

let env;

before(async () => {
  env = await acquireTestEnv();
});

after(async () => {
  if (env) await env.release();
});

async function postRawAttendance(headers = {}, rawBody = '{}') {
  const res = await fetch(`${env.baseUrl}/api/erp/attendance`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: rawBody,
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

async function fillValidUploadMetadata(page) {
  const selects = page.locator('form select');
  await selects.nth(0).selectOption('Computer Science & Engineering (CSE)');
  await selects.nth(1).selectOption('3');
  await selects.nth(2).selectOption('2024');
  await page.fill('input[placeholder="e.g. Data Structures"]', 'Data Structures');
  await selects.nth(3).selectOption('End Semester');
}

// ---------------- Feature 1 Boundaries ----------------

test('T2-F1-01: Proxy unreachable (ECONNREFUSED / DNS failure)', async (t) => {
  if (env.config.isLive) {
    t.skip('Upstream proxy fault injection runs in mock mode');
    return;
  }
  const { username, password } = env.config.credentials;
  const { res, json } = await postRawAttendance(
    { 'X-Mock-Scenario': '502-unreachable' },
    JSON.stringify({ username, password }),
  );
  assert.equal(res.status, 502);
  assert.equal(json?.success, false);
  assert.ok(['ERP_UNREACHABLE', 'ERP_PROXY_ERROR'].includes(json?.errorCode));
});

test('T2-F1-02: Proxy auth token mismatch', async (t) => {
  if (env.config.isLive && !env.proxyUrl) {
    t.skip('PROXY_URL not set in live mode');
    return;
  }
  if (env.config.isLive && !env.proxyToken) {
    t.skip('PROXY_TOKEN not set in live mode');
    return;
  }
  const { username, password } = env.config.credentials;
  const res = await fetch(`${env.proxyUrl}/api/erp/attendance`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Proxy-Token': 'wrong-token-e2e' },
    body: JSON.stringify({ username, password }),
    signal: AbortSignal.timeout(10000),
  });
  assert.ok(res.status === 401 || res.status === 403, `Expected 401/403, got ${res.status}`);
  const json = await res.json();
  assert.equal(json.success, false);
});

test('T2-F1-03: Inner proxy timeout (19s budget exceeded)', async (t) => {
  if (env.config.isLive) {
    t.skip('Inner proxy timeout fault injection runs in mock mode');
    return;
  }
  const { username, password } = env.config.credentials;
  const res = await fetch(`${env.proxyUrl}/api/erp/attendance`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Proxy-Token': env.proxyToken,
      'X-Mock-Scenario': 'inner-timeout-19s',
    },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 504);
  const json = await res.json();
  assert.equal(json.errorCode, 'ERP_TIMEOUT');
});

test('T2-F1-04: Outer Vercel proxy fetch timeout (26s exceeded)', async (t) => {
  if (env.config.isLive) {
    t.skip('Outer timeout fault injection runs in mock mode');
    return;
  }
  const { username, password } = env.config.credentials;
  const { res, json } = await postRawAttendance(
    { 'X-Mock-Scenario': '504-timeout' },
    JSON.stringify({ username, password }),
  );
  assert.equal(res.status, 504);
  assert.equal(json?.errorCode, 'ERP_TIMEOUT');
});

test('T2-F1-05: Proxy returns non-JSON 502 HTML page', async (t) => {
  if (env.config.isLive) {
    t.skip('502 HTML proxy fault injection runs in mock mode');
    return;
  }
  const { username, password } = env.config.credentials;
  const { res, json } = await postRawAttendance(
    { 'X-Mock-Scenario': '502-proxy-error' },
    JSON.stringify({ username, password }),
  );
  assert.equal(res.status, 502);
  assert.equal(json?.success, false);
  assert.equal(json?.errorCode, 'ERP_PROXY_ERROR');
});

// ---------------- Feature 2 Boundaries ----------------

test('T2-F2-01: Missing/blank username or password [live-capable]', async () => {
  for (const payload of [{}, { username: '   ', password: '' }]) {
    const { res, json } = await postRawAttendance({}, JSON.stringify(payload));
    assert.equal(res.status, 400);
    assert.equal(json?.success, false);
    assert.equal(json?.errorCode, 'VALIDATION_ERROR');
  }
});

test('T2-F2-02: Malformed JSON body & non-POST method [live-capable]', async () => {
  const { res: badRes, json: badJson } = await postRawAttendance({}, '{bad-json');
  assert.equal(badRes.status, 400);
  assert.equal(badJson?.errorCode, 'INVALID_JSON');

  const getRes = await fetch(`${env.baseUrl}/api/erp/attendance`, { method: 'GET' });
  assert.equal(getRes.status, 405);
  assert.ok((getRes.headers.get('allow') || '').toUpperCase().includes('POST'));
  const getJson = await getRes.json();
  assert.equal(getJson?.errorCode, 'METHOD_NOT_ALLOWED');
});

test('T2-F2-03: Invalid credentials (401 INVALID_CREDENTIALS) [live-capable]', async () => {
  const { res, json } = await postRawAttendance(
    {},
    JSON.stringify({ username: 'INVALIDUSN123', password: 'badpassword' }),
  );
  assert.equal(res.status, 401);
  assert.equal(json?.success, false);
  assert.equal(json?.errorCode, 'INVALID_CREDENTIALS');
  assert.ok(String(json?.error || '').length > 5);
});

test('T2-F2-04: Expired ERP session during step 2/3', async (t) => {
  if (env.config.isLive) {
    t.skip('Mock session-expired injection runs in mock mode');
    return;
  }
  const { username, password } = env.config.credentials;
  const { res, json } = await postRawAttendance(
    { 'X-Mock-Scenario': '401-expired' },
    JSON.stringify({ username, password }),
  );
  assert.equal(res.status, 401);
  assert.equal(json?.success, false);
  assert.equal(json?.errorCode, 'SESSION_EXPIRED');
});

test('T2-F2-05: Missing ASP.NET __VIEWSTATE / __EVENTVALIDATION', async (t) => {
  if (env.config.isLive) {
    t.skip('Mock missing ASP tokens injection runs in mock mode');
    return;
  }
  const { username, password } = env.config.credentials;
  const { res, json } = await postRawAttendance(
    { 'X-Mock-Scenario': 'missing-asp-tokens' },
    JSON.stringify({ username, password }),
  );
  assert.equal(res.status, 502);
  assert.equal(json?.errorCode, 'ERP_PARSE_ERROR');
});

// ---------------- Feature 3 Boundaries ----------------

test('T2-F3-01: Missing #tblAttendance in ERP HTML', async (t) => {
  if (env.config.isLive) {
    t.skip('Mock missing #tblAttendance injection runs in mock mode');
    return;
  }
  const { username, password } = env.config.credentials;
  const { res, json } = await postRawAttendance(
    { 'X-Mock-Scenario': 'missing-table' },
    JSON.stringify({ username, password }),
  );
  assert.equal(res.status, 502);
  assert.equal(json?.success, false);
  assert.equal(json?.errorCode, 'ERP_PARSE_ERROR');
});

test('T2-F3-02: Zero conducted classes (0 / 0)', async (t) => {
  if (env.config.isLive) {
    t.skip('Zero conducted mock payload runs in mock mode');
    return;
  }
  await withBrowserPage(
    {
      baseUrl: env.baseUrl,
      config: env.config,
      erpHandler: async (route) => {
        const res = await fetch(`${env.baseUrl}/api/erp/attendance`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Mock-Scenario': 'zero-conducted' },
          body: route.request().postData() || '{}',
        });
        return route.fulfill({ status: res.status, contentType: 'application/json', body: await res.text() });
      },
    },
    async (ctx) => {
      const { page } = ctx;
      await gotoApp(page, env.baseUrl);
      await dismissIntro(page, 'attendance');
      await page.fill('input[placeholder*="USN"]', '26UGENG2233');
      await page.fill('input[type="password"]', '0I6#6@4X50');
      await page.click('button:has-text("Sync Live Attendance")');
      await page.waitForSelector('text=ORIENTATION & SEMINAR');

      const body = await page.locator('.app-shell').innerText();
      assert.equal(body.includes('NaN'), false, '0/0 attendance must not render NaN');
      assert.equal(body.includes('Infinity'), false, '0/0 attendance must not render Infinity');
      assert.ok(body.includes('0%') || body.includes('0.0%'));
      ctx.assertClean();
    },
  );
});

test('T2-F3-03: High NA count with 0 conducted classes', async (t) => {
  if (env.config.isLive) {
    t.skip('Zero conducted + NA mock payload runs in mock mode');
    return;
  }
  const { username, password } = env.config.credentials;
  const { res, json } = await postRawAttendance(
    { 'X-Mock-Scenario': 'zero-conducted' },
    JSON.stringify({ username, password }),
  );
  assert.equal(res.status, 200);
  assert.equal(json.overall.conducted, 0);
  assert.equal(json.overall.noAttendance, 5);
  assert.equal(json.overall.percentage, 0);
  assert.equal(Number.isNaN(json.overall.percentage), false);
});

test('T2-F3-04: Empty or missing #sample_1 timetable table', async (t) => {
  if (env.config.isLive) {
    t.skip('Empty timetable mock payload runs in mock mode');
    return;
  }
  await withBrowserPage(
    {
      baseUrl: env.baseUrl,
      config: env.config,
      erpHandler: async (route) => {
        const res = await fetch(`${env.baseUrl}/api/erp/attendance`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Mock-Scenario': 'empty-timetable' },
          body: route.request().postData() || '{}',
        });
        return route.fulfill({ status: res.status, contentType: 'application/json', body: await res.text() });
      },
    },
    async (ctx) => {
      const { page } = ctx;
      await gotoApp(page, env.baseUrl);
      await dismissIntro(page, 'attendance');
      await page.fill('input[placeholder*="USN"]', '26UGENG2233');
      await page.fill('input[type="password"]', '0I6#6@4X50');
      await page.click('button:has-text("Sync Live Attendance")');
      await page.waitForSelector('text=ADARSH VIDYADHAR SATWAR');
      ctx.assertClean();
    },
  );
});

test('T2-F3-05: Special characters / &amp; / long names', async (t) => {
  if (env.config.isLive) {
    t.skip('Special chars mock payload runs in mock mode');
    return;
  }
  await withBrowserPage(
    {
      baseUrl: env.baseUrl,
      config: env.config,
      erpHandler: async (route) => {
        const res = await fetch(`${env.baseUrl}/api/erp/attendance`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Mock-Scenario': 'special-chars' },
          body: route.request().postData() || '{}',
        });
        return route.fulfill({ status: res.status, contentType: 'application/json', body: await res.text() });
      },
    },
    async (ctx) => {
      const { page } = ctx;
      await gotoApp(page, env.baseUrl);
      await dismissIntro(page, 'attendance');
      await page.fill('input[placeholder*="USN"]', '26UGENG2233');
      await page.fill('input[type="password"]', '0I6#6@4X50');
      await page.click('button:has-text("Sync Live Attendance")');
      await page.waitForSelector('text=ADVANCED DATA STRUCTURES, ALGORITHMS & DISTRIBUTED SYSTEMS');
      const body = await page.locator('.app-shell').innerText();
      assert.equal(body.includes('&amp;'), false);
      ctx.assertClean();
    },
  );
});

// ---------------- Feature 4 Boundaries ----------------

test('T2-F4-01: Non-JSON 504 empty body response', async (t) => {
  if (env.config.isLive) {
    t.skip('Non-JSON 504 fault injection runs in mock mode');
    return;
  }
  await withBrowserPage(
    {
      baseUrl: env.baseUrl,
      config: env.config,
      ignoredHttpErrors: ['/api/erp/attendance'],
      erpHandler: (route) => route.fulfill({ status: 504, contentType: 'text/plain', body: '' }),
    },
    async (ctx) => {
      const { page } = ctx;
      await gotoApp(page, env.baseUrl);
      await dismissIntro(page, 'attendance');
      await page.fill('input[placeholder*="USN"]', '26UGENG2233');
      await page.fill('input[type="password"]', '0I6#6@4X50');
      await page.click('button:has-text("Sync Live Attendance")');

      await page.waitForSelector('.att-alert-banner.error');
      const msg = await page.locator('.att-alert-banner.error').innerText();
      assert.equal(/Unexpected end of JSON|SyntaxError/i.test(msg), false);
      assert.ok(/timed?\s*out|504|connection|server/i.test(msg), `Expected timeout message, got "${msg}"`);
      assert.equal(ctx.pageerrors.length, 0);
    },
  );
});

test('T2-F4-02: Non-JSON 502 HTML gateway response', async (t) => {
  if (env.config.isLive) {
    t.skip('Non-JSON 502 HTML fault injection runs in mock mode');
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
          contentType: 'text/html',
          body: '<html><body><h1>502 Bad Gateway</h1></body></html>',
        }),
    },
    async (ctx) => {
      const { page } = ctx;
      await gotoApp(page, env.baseUrl);
      await dismissIntro(page, 'attendance');
      await page.fill('input[placeholder*="USN"]', '26UGENG2233');
      await page.fill('input[type="password"]', '0I6#6@4X50');
      await page.click('button:has-text("Sync Live Attendance")');

      await page.waitForSelector('.att-alert-banner.error');
      const msg = await page.locator('.att-alert-banner.error').innerText();
      assert.equal(/Unexpected token|SyntaxError/i.test(msg), false);
      assert.ok(msg.trim().length > 10);
      assert.equal(ctx.pageerrors.length, 0);
    },
  );
});

test('T2-F4-03: Client-side timeoutMs abort', async (t) => {
  if (env.config.isLive) {
    t.skip('Client-side timeout simulation runs in mock mode');
    return;
  }
  let slowHandlerFulfilled = false;
  let timerId = null;
  let resolveSleep = null;
  try {
    await withBrowserPage(
      {
        baseUrl: env.baseUrl,
        config: env.config,
        ignoreFailedRequest: (url) => url.includes('/api/erp/attendance'),
        erpHandler: async (route) => {
          await new Promise((r) => {
            resolveSleep = r;
            timerId = setTimeout(r, 32000);
          });
          await route
            .fulfill({ status: 504, contentType: 'text/plain', body: '' })
            .then(() => {
              slowHandlerFulfilled = true;
            })
            .catch(() => {});
        },
      },
      async (ctx) => {
        const { page } = ctx;
        await gotoApp(page, env.baseUrl);
        await dismissIntro(page, 'attendance');
        await page.fill('input[placeholder*="USN"]', '26UGENG2233');
        await page.fill('input[type="password"]', '0I6#6@4X50');
        const t0 = Date.now();
        await page.click('button:has-text("Sync Live Attendance")');

        await page.waitForSelector('.att-alert-banner.error', { timeout: 31500 });
        const elapsed = Date.now() - t0;
        assert.ok(elapsed < 31500, `Expected client-side timeoutMs abort < 31500ms, got ${elapsed}ms`);
        assert.equal(
          slowHandlerFulfilled,
          false,
          'Error banner must be triggered by client timeoutMs abort, not late 32s 504 fallback',
        );
        const btnDisabled = await page.locator('button:has-text("Sync Live Attendance")').isDisabled();
        assert.equal(btnDisabled, false, 'Submit button must be re-enabled after timeout abort');
        assert.equal(ctx.pageerrors.length, 0);
      },
    );
  } finally {
    if (timerId) clearTimeout(timerId);
    if (resolveSleep) resolveSleep();
  }
});

test('T2-F4-04: Network offline / aborted request', async (t) => {
  if (env.config.isLive) {
    t.skip('Network abort fault injection runs in mock mode');
    return;
  }
  await withBrowserPage(
    {
      baseUrl: env.baseUrl,
      config: env.config,
      ignoreFailedRequest: (url) => url.includes('/api/erp/attendance'),
      erpHandler: (route) => route.abort('failed'),
    },
    async (ctx) => {
      const { page } = ctx;
      await gotoApp(page, env.baseUrl);
      await dismissIntro(page, 'attendance');
      await page.fill('input[placeholder*="USN"]', '26UGENG2233');
      await page.fill('input[type="password"]', '0I6#6@4X50');
      await page.click('button:has-text("Sync Live Attendance")');

      await page.waitForSelector('.att-alert-banner.error');
      const btnDisabled = await page.locator('button:has-text("Sync Live Attendance")').isDisabled();
      assert.equal(btnDisabled, false);
      assert.equal(ctx.pageerrors.length, 0);
    },
  );
});

test('T2-F4-05: Error banner dismiss & purgeErpStorage [live-capable]', async () => {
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

      await page.waitForSelector('.att-alert-banner.error');
      await page.click('.att-alert-banner.error button');
      assert.equal(await page.locator('.att-alert-banner.error').count(), 0);

      await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
      const storage = await page.evaluate(() => ({
        ls: JSON.stringify(localStorage),
        ss: JSON.stringify(sessionStorage),
      }));
      assert.equal(storage.ls.includes('badpassword'), false);
      assert.equal(storage.ss.includes('badpassword'), false);
      assert.equal(storage.ls.includes('INVALIDUSN123'), false);
    },
  );
});

// ---------------- Feature 5 Boundaries ----------------

test('T2-F5-01: Corrupted localStorage[dsu_attendance_target] [live-capable]', async () => {
  for (const corruptValue of ['not-a-number', 'NaN', '200', '-5']) {
    await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
      const { page } = ctx;
      await gotoApp(page, env.baseUrl, {
        beforeLoadScript: `localStorage.setItem('dsu_attendance_target', ${JSON.stringify(corruptValue)});`,
      });
      await dismissIntro(page, 'attendance');

      const body = await page.locator('.app-shell').innerText();
      assert.equal(body.includes('NaN%'), false, `Corrupt value "${corruptValue}" rendered NaN%`);

      const stored = await page.evaluate(() => localStorage.getItem('dsu_attendance_target'));
      const parsed = Number(stored);
      assert.ok(
        Number.isInteger(parsed) && parsed >= 60 && parsed <= 95,
        `Expected sanitized integer target in [60..95] for "${corruptValue}", got "${stored}"`,
      );
      ctx.assertClean();
    });
  }
});

test('T2-F5-02: Light-mode contrast on Attendance view [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'attendance');

    const isDark = await page.locator('.app-shell').evaluate((el) => el.classList.contains('dark-theme'));
    if (isDark) {
      await page.click('button.theme-button');
    }
    const stillDark = await page.locator('.app-shell').evaluate((el) => el.classList.contains('dark-theme'));
    assert.equal(stillDark, false, 'Expected light mode (.app-shell without .dark-theme)');

    await assertElementsContrast(
      page,
      ['h1', '.attendance-page h2', '.att-card h3', '.att-card h4', '.att-card label', '.att-metric-label'],
      4.5,
      'Light-mode Attendance',
    );
    ctx.assertClean();
  });
});

test('T2-F5-03: Edit subject with total < attended [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'attendance');

    await page.locator('button[title="Edit subject"]').first().click();
    await page.waitForSelector('.att-modal-overlay');

    const modalNumbers = page.locator('.att-modal-overlay input[type="number"]');
    await modalNumbers.nth(0).fill('10');
    await modalNumbers.nth(1).fill('5');
    await page.click('.att-modal-overlay button:has-text("Save Changes")');

    // Spec requires blocking save and displaying validation error (modal must NOT silently close)
    assert.equal(
      await page.locator('.att-modal-overlay').count(),
      1,
      'Edit modal must remain open when total < attended',
    );
    const modalText = await page.locator('.att-modal-overlay').innerText();
    assert.match(
      modalText,
      /cannot exceed|less than|greater|invalid|attended/i,
      `Expected validation error inside modal, got "${modalText}"`,
    );
    ctx.assertClean();
  });
});

test('T2-F5-04: Add Custom Subject missing title / negative counts [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'attendance');

    const initialCountText = await page.locator('button:has-text("Enrolled Subjects")').innerText();
    await page.click('button:has-text("Add Custom Subject")');
    await page.waitForSelector('.att-modal-overlay');

    await page.click('.att-modal-overlay button:has-text("Add Subject")');
    assert.equal(await page.locator('.att-modal-overlay').count(), 1, 'Empty title must not submit');

    await page.fill('input[placeholder="e.g. Operating Systems"]', 'Negative Test');
    const modalNumbers = page.locator('.att-modal-overlay input[type="number"]');
    await modalNumbers.nth(0).fill('-2');
    await modalNumbers.nth(1).fill('5');
    await page.click('.att-modal-overlay button:has-text("Add Subject")');
    await page.click('.att-modal-overlay button:has-text("Cancel")').catch(() => {});

    const afterCountText = await page.locator('button:has-text("Enrolled Subjects")').innerText();
    assert.equal(afterCountText, initialCountText);
    ctx.assertClean();
  });
});

test('T2-F5-05: Delete subject & Quick Calc invalid/zero inputs [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'attendance');

    const beforeMatch = /Enrolled Subjects \((\d+)\)/.exec(
      await page.locator('button:has-text("Enrolled Subjects")').innerText(),
    );
    const beforeCount = Number.parseInt(beforeMatch[1], 10);

    await page.locator('button[title="Delete subject"]').first().click();
    const afterMatch = /Enrolled Subjects \((\d+)\)/.exec(
      await page.locator('button:has-text("Enrolled Subjects")').innerText(),
    );
    assert.equal(Number.parseInt(afterMatch[1], 10), beforeCount - 1);

    await page.click('button:has-text("Quick Scenario Calculator")');
    const numInputs = page.locator('input[type="number"]');
    await numInputs.nth(0).fill('0');
    await numInputs.nth(1).fill('0');
    await numInputs.nth(2).fill('0');
    let body = await page.locator('.app-shell').innerText();
    assert.equal(body.includes('NaN'), false);
    assert.equal(body.includes('Infinity'), false);

    await numInputs.nth(0).fill('12');
    await numInputs.nth(1).fill('10');
    body = await page.locator('.app-shell').innerText();
    assert.equal(body.includes('NaN'), false);
    assert.equal(body.includes('Infinity'), false);
    ctx.assertClean();
  });
});

// ---------------- Feature 6 Boundaries ----------------

test('T2-F6-01: clipboard.writeText failure on Discord copy [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl, {
      beforeLoadScript: `
        Object.defineProperty(navigator, 'clipboard', {
          value: { writeText: () => Promise.reject(new Error('Clipboard denied')) },
          configurable: true
        });
      `,
    });
    await page.waitForSelector('.intro-page');
    await page.click('button:has-text("Discord: __eshxxn.")');
    await page.waitForTimeout(200);
    assert.equal(ctx.pageerrors.length, 0, 'Clipboard rejection must not cause uncaught pageerror');
  });
});

test('T2-F6-02: record_site_visit RPC fails (500)', async (t) => {
  if (env.config.isLive) {
    t.skip('Supabase RPC 500 fault injection runs in mock mode');
    return;
  }
  await withBrowserPage(
    {
      baseUrl: env.baseUrl,
      config: env.config,
      siteVisitStatus: 500,
      ignoredHttpErrors: ['record_site_visit'],
      ignoreConsoleError: (txt) => txt.includes('500'),
    },
    async (ctx) => {
      const { page } = ctx;
      await gotoApp(page, env.baseUrl);
      await page.waitForSelector('.intro-page');
      assert.equal(await page.locator('button.intro-enter').isVisible(), true);
      assert.equal(ctx.pageerrors.length, 0);
    },
  );
});

test('T2-F6-03: Intro video load failure (404)', async (t) => {
  if (env.config.isLive) {
    t.skip('Video 404 fault injection runs in mock mode');
    return;
  }
  await withBrowserPage(
    {
      baseUrl: env.baseUrl,
      config: env.config,
      introVideoStatus: 404,
      ignoredHttpErrors: ['eshxxn-intro.mp4'],
      ignoreConsoleError: (txt) => txt.includes('404'),
    },
    async (ctx) => {
      const { page } = ctx;
      await gotoApp(page, env.baseUrl);
      await page.waitForSelector('.intro-page');
      await dismissIntro(page, 'hub');
      assert.equal(await page.locator('button.nav-link.active:has-text("Browse papers")').count(), 1);
      assert.equal(ctx.pageerrors.length, 0);
    },
  );
});

test('T2-F6-04: Rapid repeated theme toggles & mobile 375x812 [live-capable]', async () => {
  await withBrowserPage(
    { baseUrl: env.baseUrl, config: env.config, viewport: { width: 375, height: 812 } },
    async (ctx) => {
      const { page } = ctx;
      await gotoApp(page, env.baseUrl);
      await dismissIntro(page, 'hub');

      const startDark = await page.locator('.app-shell').evaluate((el) => el.classList.contains('dark-theme'));
      for (let i = 0; i < 5; i += 1) {
        await page.click('button.theme-button');
      }
      const endDark = await page.locator('.app-shell').evaluate((el) => el.classList.contains('dark-theme'));
      assert.equal(endDark, !startDark);

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      assert.equal(overflow, false, 'Mobile 375x812 must have no horizontal overflow');
      ctx.assertClean();
    },
  );
});

test('T2-F6-05: Non-3D CSS preservation across all views [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'hub');

    for (const tab of ['Browse papers', 'Attendance', 'Upload']) {
      await page.click(`button.nav-link:has-text("${tab}")`);
      await assertNo3D(page);
      await page.click('button.theme-button');
      await assertNo3D(page);
      await page.click('button.theme-button');
    }
    ctx.assertClean();
  });
});

// ---------------- Feature 7 Boundaries ----------------

test('T2-F7-01: Empty search results ("ZZZZ_NONEXISTENT_XYZ_999") [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'hub');

    await page.fill('input[placeholder="Search by subject name or code"]', 'ZZZZ_NONEXISTENT_XYZ_999');
    await page.click('button:has-text("Search")');
    await page.waitForSelector('text=Showing 0 papers');
    assert.ok((await page.locator('text=No papers match those filters.').count()) > 0);
    assert.equal(await page.locator('button:has-text("Load more papers")').count(), 0);
    ctx.assertClean();
  });
});

test('T2-F7-02: Special characters / whitespace-only search [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'hub');

    await page.fill('input[placeholder="Search by subject name or code"]', '   ');
    await page.click('button:has-text("Search")');
    assert.ok((await page.locator('.paper-card').count()) > 0);

    await page.fill('input[placeholder="Search by subject name or code"]', 'C++ & (CS)');
    await page.click('button:has-text("Search")');
    assert.equal(ctx.pageerrors.length, 0);
    ctx.assertClean();
  });
});

test('T2-F7-03: Supabase papers pagination beyond 1,000 rows', async (t) => {
  if (env.config.isLive) {
    t.skip('Mock >1000 Supabase pagination test runs in mock mode');
    return;
  }
  await withBrowserPage(
    { baseUrl: env.baseUrl, config: env.config, supabasePapersCount: 1250 },
    async (ctx) => {
      const { page } = ctx;
      await gotoApp(page, env.baseUrl);
      await dismissIntro(page, 'hub');

      await page.waitForFunction(
        () => /Showing (\d+) papers/.test(document.body.innerText) &&
          Number.parseInt(/Showing (\d+) papers/.exec(document.body.innerText)[1], 10) >= 2500,
      );
      assert.ok(
        ctx.capturedPapersRequests.some((u) => u.includes('offset=1000')),
        `Expected paginated offset=1000 request, saw ${JSON.stringify(ctx.capturedPapersRequests)}`,
      );
      ctx.assertClean();
    },
  );
});

test('T2-F7-04: Supabase papers query failure fallback', async (t) => {
  if (env.config.isLive) {
    t.skip('Supabase 500 fallback fault injection runs in mock mode');
    return;
  }
  await withBrowserPage(
    {
      baseUrl: env.baseUrl,
      config: env.config,
      supabasePapersStatus: 500,
      ignoredHttpErrors: ['/rest/v1/papers'],
      ignoreConsoleError: (txt) => txt.includes('500') || txt.includes('papers'),
    },
    async (ctx) => {
      const { page } = ctx;
      await gotoApp(page, env.baseUrl);
      await dismissIntro(page, 'hub');

      await page.waitForSelector('.paper-card');
      const showingText = await page.locator('text=/Showing \\d+ papers/').innerText();
      const total = Number.parseInt(/Showing (\d+) papers/.exec(showingText)[1], 10);
      assert.ok(total >= 1350, `Expected fallback to bundled >=1350 papers, got ${total}`);
      assert.equal(ctx.pageerrors.length, 0);
    },
  );
});

test('T2-F7-05: Reset after combined search + 5 filters + pagination [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'hub');

    await page.click('button:has-text("Load more papers")');
    assert.equal(await page.locator('.paper-card').count(), 72);

    const selects = page.locator('select');
    await selects.nth(0).selectOption('Computer Science & Engineering (CSE)');
    await selects.nth(1).selectOption('1');
    await selects.nth(2).selectOption('1');
    await selects.nth(3).selectOption('2024');
    await selects.nth(4).selectOption('End Semester');
    await page.fill('input[placeholder="Search by subject name or code"]', '20EN');

    await page.click('button:has-text("Reset")');
    assert.equal(await page.locator('input[placeholder="Search by subject name or code"]').inputValue(), '');
    for (let i = 0; i < 5; i += 1) {
      assert.equal(await selects.nth(i).inputValue(), '');
    }
    assert.equal(await page.locator('.paper-card').count(), 36);
    ctx.assertClean();
  });
});

// ---------------- Feature 8 Boundaries ----------------

test('T2-F8-01: Missing required upload metadata [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'hub');
    await page.click('button.nav-link:has-text("Upload")');

    await page.click('button[type="submit"]:has-text("Upload paper")');
    await page.waitForSelector('.upload-status.error');
    const msg = await page.locator('.upload-status.error').innerText();
    assert.ok(msg.trim().length > 5);

    await page.locator('input[type="file"]').nth(0).setInputFiles({
      name: 'valid.pdf',
      mimeType: 'application/pdf',
      buffer: VALID_PDF_BYTES,
    });
    await page.click('button[type="submit"]:has-text("Upload paper")');
    await page.waitForSelector('.upload-status.error');
    assert.equal(ctx.capturedUploadRequests.length, 0);
    ctx.assertClean();
  });
});

test('T2-F8-02: Unsupported file type (bad.txt) [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'hub');
    await page.click('button.nav-link:has-text("Upload")');

    await fillValidUploadMetadata(page);
    await page.locator('input[type="file"]').nth(0).setInputFiles({
      name: 'bad.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('not a pdf'),
    });
    await page.click('button[type="submit"]:has-text("Upload paper")');
    await page.waitForSelector('.upload-status.error');
    const msg = await page.locator('.upload-status.error').innerText();
    assert.match(msg, /PDF or PNG/i);
    assert.match(msg, /10 MB/i);
    assert.equal(ctx.capturedUploadRequests.length, 0);
    ctx.assertClean();
  });
});

test('T2-F8-03: Oversized file (> 10 MB) [live-capable]', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'hub');
    await page.click('button.nav-link:has-text("Upload")');

    await fillValidUploadMetadata(page);
    const bigBuf = Buffer.alloc(10.5 * 1024 * 1024, 0x25);
    await page.locator('input[type="file"]').nth(0).setInputFiles({
      name: 'oversized.pdf',
      mimeType: 'application/pdf',
      buffer: bigBuf,
    });
    await page.click('button[type="submit"]:has-text("Upload paper")');
    await page.waitForSelector('.upload-status.error');
    const msg = await page.locator('.upload-status.error').innerText();
    assert.ok(msg.includes('10 MB'), `Expected 10 MB error, got "${msg}"`);
    assert.equal(ctx.capturedUploadRequests.length, 0);
    ctx.assertClean();
  });
});

test('T2-F8-04: Folder upload with OS junk (.DS_Store, Thumbs.db)', async (t) => {
  if (env.config.isLive) {
    t.skip('Mock folder submission skipped in live mode to avoid mutating storage');
    return;
  }
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'hub');
    await page.click('button.nav-link:has-text("Upload")');

    await fillValidUploadMetadata(page);
    await withTempFolder(
      {
        '.DS_Store': Buffer.from('junk'),
        'Thumbs.db': Buffer.from('junk'),
      },
      async (junkDir) => {
        await page.locator('input[type="file"][webkitdirectory]').setInputFiles(junkDir);
        await page.click('button[type="submit"]:has-text("Upload paper")');
        await page.waitForSelector('.upload-status.error');
        assert.equal(ctx.capturedUploadRequests.length, 0);
      },
    );

    await withTempFolder(
      {
        '.DS_Store': Buffer.from('junk'),
        'valid-paper.pdf': VALID_PDF_BYTES,
      },
      async (mixedDir) => {
        await page.locator('input[type="file"][webkitdirectory]').setInputFiles(mixedDir);
        await page.click('button[type="submit"]:has-text("Upload paper")');
        await page.waitForSelector('.upload-status.success');
        assert.equal(ctx.capturedUploadRequests.length, 1);
        assert.deepEqual(
          ctx.capturedUploadRequests[0].files.map((f) => f.filename.split('/').pop()),
          ['valid-paper.pdf'],
        );
      },
    );
    ctx.assertClean();
  });
});

test('T2-F8-05: Edge Function 500 / Google Drive auth error', async (t) => {
  if (env.config.isLive) {
    t.skip('Mock upload Edge Function 500 runs in mock mode');
    return;
  }
  await withBrowserPage(
    {
      baseUrl: env.baseUrl,
      config: env.config,
      uploadStatus: 500,
      ignoredHttpErrors: ['upload-paper'],
      ignoreConsoleError: (txt) => txt.includes('500') || txt.includes('upload'),
    },
    async (ctx) => {
      const { page } = ctx;
      await gotoApp(page, env.baseUrl);
      await dismissIntro(page, 'hub');
      await page.click('button.nav-link:has-text("Upload")');

      await fillValidUploadMetadata(page);
      await page.locator('input[type="file"]').nth(0).setInputFiles({
        name: 'valid.pdf',
        mimeType: 'application/pdf',
        buffer: VALID_PDF_BYTES,
      });
      await page.click('button[type="submit"]:has-text("Upload paper")');
      await page.waitForSelector('.upload-status.error');
      assert.equal(await page.locator('.upload-status.success').count(), 0);
      const errText = await page.locator('.upload-status.error').innerText();
      assert.ok(errText.trim().length > 5);
      assert.equal(ctx.pageerrors.length, 0);
    },
  );
});
