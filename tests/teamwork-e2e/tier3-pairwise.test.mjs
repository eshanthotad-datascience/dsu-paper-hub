import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { acquireTestEnv } from './lib/test-env.mjs';
import {
  assertElementsContrast,
  assertNo3D,
  dismissIntro,
  gotoApp,
  withBrowserPage,
} from './lib/browser.mjs';

let env;

before(async () => {
  env = await acquireTestEnv();
});

after(async () => {
  if (env) await env.release();
});

test('T3-01: Theme Toggle + Attendance Light-Mode Contrast (F6 + F5)', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'attendance');

    for (const wantDark of [false, true, false]) {
      const isDark = await page.locator('.app-shell').evaluate((el) => el.classList.contains('dark-theme'));
      if (isDark !== wantDark) await page.click('button.theme-button');
      await assertElementsContrast(
        page,
        ['h1', '.attendance-page h2', '.att-card h3', '.att-card h4', '.att-card label', '.att-metric-label'],
        4.5,
        `Contrast failed in ${wantDark ? 'dark' : 'light'} mode`,
      );
    }
    ctx.assertClean();
  });
});

test('T3-02: Intro -> Attendance -> Sync -> Target % -> +1/Undo/QuickCalc (F6 + F2 + F3 + F5)', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'attendance');

    const { username, password, expectedStudentName } = env.config.credentials;
    await page.fill('input[placeholder*="USN"]', username);
    await page.fill('input[type="password"]', password);
    await page.click('button:has-text("Sync Live Attendance")');
    await page.waitForSelector(`text=${expectedStudentName}`, { timeout: env.config.timeouts.erpApiMs });

    await page.click('button.att-chip:has-text("85%")');
    assert.ok((await page.locator('text=Goal: 85%').count()) > 0);

    const beforeCard = await page.locator('text=/\\d+ \\/ \\d+/').first().innerText();
    await page.locator('button.att-btn-plus.present').first().click();
    assert.notEqual(await page.locator('text=/\\d+ \\/ \\d+/').first().innerText(), beforeCard);
    await page.locator('button.att-btn-undo').first().click();
    assert.equal(await page.locator('text=/\\d+ \\/ \\d+/').first().innerText(), beforeCard);

    await page.click('button:has-text("Quick Scenario Calculator")');
    await page.waitForSelector('text=Quick Attendance Simulator');
    ctx.assertClean();
  });
});

test('T3-03: Browse Filters + Search + Load More + Reset + Theme Switch (F7 + F6)', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'hub');

    const isDark = await page.locator('.app-shell').evaluate((el) => el.classList.contains('dark-theme'));
    if (!isDark) await page.click('button.theme-button');

    const selects = page.locator('select');
    await selects.nth(0).selectOption('Computer Science & Engineering (CSE)');
    await selects.nth(3).selectOption('2024');
    await page.fill('input[placeholder="Search by subject name or code"]', 'Data');
    await page.click('button:has-text("Search")');
    assert.ok((await page.locator('.paper-card').count()) >= 1);

    await page.click('button:has-text("Reset")');
    assert.equal(await page.locator('.paper-card').count(), 36);
    await page.click('button:has-text("Load more papers")');
    assert.equal(await page.locator('.paper-card').count(), 72);

    const firstLinks = await page.evaluate(() => {
      const a = [...document.querySelectorAll('.paper-card a')].slice(0, 2);
      return a.map((el) => el.getAttribute('href'));
    });
    assert.notEqual(firstLinks[0], firstLinks[1]);
    await assertNo3D(page);
    ctx.assertClean();
  });
});

test('T3-04: Upload Validation + Tab Switch State Retention (F8 + F6)', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'hub');
    await page.click('button.nav-link:has-text("Upload")');

    await page.fill('input[placeholder="e.g. Data Structures"]', 'Algorithms');
    await page.locator('input[type="file"]').nth(0).setInputFiles({
      name: 'bad.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('bad'),
    });
    const selects = page.locator('form select');
    await selects.nth(0).selectOption('Computer Science & Engineering (CSE)');
    await selects.nth(1).selectOption('3');
    await selects.nth(2).selectOption('2024');
    await selects.nth(3).selectOption('End Semester');
    await page.click('button[type="submit"]:has-text("Upload paper")');
    await page.waitForSelector('.upload-status.error');

    await page.click('button.nav-link:has-text("Browse papers")');
    await page.waitForSelector('.paper-card');
    await page.click('button.nav-link:has-text("Upload")');
    assert.equal(await page.locator('button[type="submit"]:has-text("Upload paper")').count(), 1);
    ctx.assertClean();
  });
});

test('T3-05: Repeated ERP Logins Reliability (F1 + F2 + F4)', async () => {
  const { username, password, expectedStudentName } = env.config.credentials;

  for (let i = 0; i < 3; i += 1) {
    const res = await fetch(`${env.baseUrl}/api/erp/attendance`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
      signal: AbortSignal.timeout(env.config.timeouts.erpApiMs),
    });
    assert.equal(res.status, 200, `API repeat attempt #${i + 1} failed with ${res.status}`);
    const json = await res.json();
    assert.equal(json.success, true);
    assert.ok(String(json.studentName || '').toUpperCase().includes(expectedStudentName));
  }

  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'attendance');

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      if (attempt === 1) {
        await page.fill('input[placeholder*="USN"]', username);
        await page.fill('input[type="password"]', password);
        await page.click('button:has-text("Sync Live Attendance")');
      } else {
        await page.click('button:has-text("Re-sync ERP")');
      }
      await page.waitForSelector(`text=${expectedStudentName}`, { timeout: env.config.timeouts.erpApiMs });
      assert.equal(await page.locator('.att-alert-banner.error').count(), 0);
    }
    ctx.assertClean();
  });
});

test('T3-06: Subject CRUD + Timetable + Academic Calendar (F5)', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'attendance');

    await page.click('button:has-text("Add Custom Subject")');
    await page.fill('input[placeholder="e.g. Operating Systems"]', 'Compiler Design');
    await page.fill('input[placeholder="e.g. 26EN1101"]', 'CS501');
    await page.fill('input[placeholder="e.g. 20"]', '8');
    await page.fill('input[placeholder="e.g. 24"]', '10');
    await page.click('button:has-text("Add Subject")');
    await page.waitForSelector('text=Compiler Design');

    await page.locator('button[title="Edit subject"]').first().click();
    await page.waitForSelector('.att-modal-overlay');
    const titleVal = await page.locator('.att-modal-overlay input:not([type="number"])').first().inputValue();
    assert.equal(titleVal.includes('(Theory)'), false, `Edit modal should use baseName without suffix, got "${titleVal}"`);

    const numInputs = page.locator('.att-modal-overlay input[type="number"]');
    await numInputs.nth(0).fill('12');
    await numInputs.nth(1).fill('5');
    await page.click('.att-modal-overlay button:has-text("Save Changes")');
    assert.equal(await page.locator('.att-modal-overlay').count(), 1, 'Invalid total < attended must block save');

    await numInputs.nth(0).fill('9');
    await numInputs.nth(1).fill('10');
    await page.click('.att-modal-overlay button:has-text("Save Changes")');
    await page.waitForSelector('.att-modal-overlay', { state: 'detached' });

    assert.ok((await page.locator('text=DSU Academic Calendar Outlook').count()) > 0);
    await page.click('button:has-text("View Weekly Timetable")');
    const ttText = await page.evaluate(() => document.body.innerText);
    assert.ok(ttText.includes('Activity'));
    ctx.assertClean();
  });
});

test('T3-07: NA Exclusion Across Dashboard & Quick Calculator (F5)', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'attendance');

    await page.click('button[aria-label="Increase No Attendance"]');
    await page.click('button[aria-label="Increase No Attendance"]');
    assert.ok((await page.locator('text=2 / 80 slots').count()) > 0);
    assert.ok((await page.locator('text=80.8%').count()) > 0);

    await page.click('button:has-text("Quick Scenario Calculator")');
    const nums = page.locator('input[type="number"]');
    await nums.nth(0).fill('60');
    await nums.nth(1).fill('80');
    await nums.nth(2).fill('0');
    await page.waitForSelector('text=75.0%');
    await nums.nth(2).fill('5');
    assert.ok((await page.locator('text=75.0%').count()) > 0);
    ctx.assertClean();
  });
});

test('T3-08: Intro Audio + Socials + Discord Copy + Enter Hub (F6)', async () => {
  await withBrowserPage(
    { baseUrl: env.baseUrl, config: env.config, permissions: ['clipboard-read', 'clipboard-write'] },
    async (ctx) => {
      const { page } = ctx;
      await gotoApp(page, env.baseUrl);
      await page.waitForSelector('.intro-page');

      await page.click('button.intro-sound');
      assert.equal(await page.locator('video.intro-video').evaluate((v) => v.muted), false);

      const linksCount = await page.locator('.intro-page a[target="_blank"]').count();
      assert.ok(linksCount >= 3);

      await page.click('button:has-text("Discord: __eshxxn.")');
      await page.waitForSelector('button:has-text("Discord copied")');

      await dismissIntro(page, 'hub');
      const recorded = await page.evaluate(() => localStorage.getItem('dsu-paper-hub-visitor-recorded'));
      assert.equal(recorded, 'true');
      ctx.assertClean();
    },
  );
});

test('T3-09: Auth Error Recovery (F4 + F2 + F5)', async () => {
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
      await page.fill('input[type="password"]', 'wrongpass');
      await page.click('button:has-text("Sync Live Attendance")');
      await page.waitForSelector('.att-alert-banner.error', { timeout: env.config.timeouts.erpApiMs });

      const { username, password, expectedStudentName } = env.config.credentials;
      await page.fill('input[placeholder*="USN"]', username);
      await page.fill('input[type="password"]', password);
      await page.click('button:has-text("Sync Live Attendance")');
      await page.waitForSelector(`text=${expectedStudentName}`, { timeout: env.config.timeouts.erpApiMs });

      assert.equal(await page.locator('.att-alert-banner.error').count(), 0);
      assert.equal(ctx.pageerrors.length, 0);
    },
  );
});

test('T3-10: Paper Hub Catalog + Upload Metadata Alignment (F7 + F8)', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'hub');

    const browseOptions = await page.locator('select').nth(4).locator('option').allInnerTexts();
    await page.click('button.nav-link:has-text("Upload")');
    const uploadTypeOptions = await page.locator('form select').nth(3).locator('option').allInnerTexts();

    assert.ok(browseOptions.includes('Mid Semester') && uploadTypeOptions.includes('Mid Semester'));
    assert.ok(browseOptions.includes('End Semester') && uploadTypeOptions.includes('End Semester'));

    const uploadSemOptions = await page.locator('form select').nth(1).locator('option').allInnerTexts();
    for (let s = 1; s <= 8; s += 1) {
      assert.ok(uploadSemOptions.some((opt) => opt.includes(`Semester ${s}`)));
    }
    ctx.assertClean();
  });
});
