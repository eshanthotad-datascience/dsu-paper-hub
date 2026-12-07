import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { acquireTestEnv } from './lib/test-env.mjs';
import { VALID_PDF_BYTES } from './lib/fixtures.mjs';
import {
  assertElementsContrast,
  assertNo3D,
  dismissIntro,
  gotoApp,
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

test('T4-01: First-Time Student: Intro -> Paper Search -> Preview & Download', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await page.waitForSelector('video.intro-video');
    assert.match(await page.locator('.intro-page').innerText(), /visitors/i);

    await dismissIntro(page, 'hub');
    await page.waitForSelector('.paper-card');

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
    } else {
      assert.match(showingText, /^Showing [1-9]\d* papers$/);
      assert.ok(matchCount >= 1);
    }

    await page.click('button:has-text("Reset")');
    const selects = page.locator('select');
    await selects.nth(0).selectOption('Computer Science & Engineering (CSE)');
    await selects.nth(4).selectOption('End Semester');
    await page.click('button:has-text("Load more papers")');

    const links = await page.evaluate(() => {
      const a = [...document.querySelectorAll('.paper-card a')].slice(0, 2);
      return a.map((el) => ({ text: el.innerText.trim(), href: el.getAttribute('href') || '' }));
    });
    assert.equal(links.length, 2);
    assert.notEqual(links[0].href, links[1].href);

    await page.click('button:has-text("Reset")');
    assert.equal(await page.locator('.paper-card').count(), 36);
    await assertNo3D(page);
    ctx.assertClean();
  });
});

test('T4-02: Live DSU Student ERP Journey (Repeatable Login 26UGENG2233)', async () => {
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
    assert.match(subjectsBtn, /Enrolled Subjects \([1-9]\d*\)/);

    await page.click('button:has-text("View Weekly Timetable")');
    await page.waitForSelector('text=Personalized Weekly Class Schedule');
    await page.click('button:has-text("Hide Weekly Timetable")');

    await page.click('button:has-text("Re-sync ERP")');
    await page.waitForSelector(`text=${expectedStudentName}`, { timeout: env.config.timeouts.erpApiMs });
    assert.equal(await page.locator('.att-alert-banner.error').count(), 0);

    const lsDump = await page.evaluate(() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage));
    assert.equal(lsDump.includes(password), false);
    await assertNo3D(page);
    ctx.assertClean();
  });
});

test('T4-03: Attendance Planning & What-If Simulation Session', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'attendance');

    await page.click('button.att-chip:has-text("85%")');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#root > *');
    await dismissIntro(page, 'attendance');
    assert.ok((await page.locator('text=Goal: 85%').count()) > 0);
    assert.equal((await page.locator('.app-shell').innerText()).includes('NaN'), false);

    const beforeCard = await page.locator('text=/\\d+ \\/ \\d+/').first().innerText();
    await page.locator('button.att-btn-plus.present').first().click();
    await page.locator('button.att-btn-plus.absent').first().click();
    await page.locator('button.att-btn-undo').first().click();
    await page.locator('button.att-btn-undo').first().click();
    assert.equal(await page.locator('text=/\\d+ \\/ \\d+/').first().innerText(), beforeCard);

    await page.click('button[aria-label="Increase No Attendance"]');
    assert.ok((await page.locator('text=1 / 79 slots').count()) > 0);

    await page.click('button:has-text("View Weekly Timetable")');
    await page.waitForSelector('text=Personalized Weekly Class Schedule');

    await page.click('button:has-text("Quick Scenario Calculator")');
    await page.waitForSelector('text=Quick Attendance Simulator');
    await page.click('button:has-text("Enrolled Subjects")');

    await page.click('button:has-text("Add Custom Subject")');
    await page.fill('input[placeholder="e.g. Operating Systems"]', 'Cloud Computing');
    await page.fill('input[placeholder="e.g. 26EN1101"]', 'CS601');
    await page.fill('input[placeholder="e.g. 20"]', '15');
    await page.fill('input[placeholder="e.g. 24"]', '20');
    await page.click('button:has-text("Add Subject")');
    await page.waitForSelector('text=Cloud Computing');

    await page.locator('button[title="Delete subject"]').last().click();
    await assertNo3D(page);
    ctx.assertClean();
  });
});

test('T4-04: Student Contributor Paper Upload Flow', async () => {
  await withBrowserPage({ baseUrl: env.baseUrl, config: env.config }, async (ctx) => {
    const { page } = ctx;
    await gotoApp(page, env.baseUrl);
    await dismissIntro(page, 'hub');
    await page.click('button.nav-link:has-text("Upload")');

    await page.click('button[type="submit"]:has-text("Upload paper")');
    await page.waitForSelector('.upload-status.error');

    const selects = page.locator('form select');
    await selects.nth(0).selectOption('Computer Science & Engineering (CSE)');
    await selects.nth(1).selectOption('3');
    await selects.nth(2).selectOption('2024');
    await page.fill('input[placeholder="e.g. Data Structures"]', 'Data Structures');
    await selects.nth(3).selectOption('End Semester');

    await page.locator('input[type="file"]').nth(0).setInputFiles({
      name: 'invalid.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('bad'),
    });
    await page.click('button[type="submit"]:has-text("Upload paper")');
    await page.waitForSelector('.upload-status.error');

    if (env.config.isMock) {
      await withTempFolder(
        {
          '.DS_Store': Buffer.from('junk'),
          'ds-2024.pdf': VALID_PDF_BYTES,
        },
        async (dirPath) => {
          await page.locator('input[type="file"][webkitdirectory]').setInputFiles(dirPath);
          await page.click('button[type="submit"]:has-text("Upload paper")');
          await page.waitForSelector('.upload-status.success');
          assert.equal(ctx.capturedUploadRequests.length, 1);
          assert.deepEqual(
            ctx.capturedUploadRequests[0].files.map((f) => f.filename.split('/').pop()),
            ['ds-2024.pdf'],
          );
        },
      );
    }

    await assertNo3D(page);
    ctx.assertClean();
  });
});

test('T4-05: Cross-Theme Accessibility & Mobile Responsive Journey (375x812)', async () => {
  await withBrowserPage(
    { baseUrl: env.baseUrl, config: env.config, viewport: { width: 375, height: 812 } },
    async (ctx) => {
      const { page } = ctx;
      await gotoApp(page, env.baseUrl);
      await dismissIntro(page, 'hub');

      const headerPos = await page.locator('header').evaluate((el) => getComputedStyle(el).position);
      assert.equal(headerPos, 'sticky');

      for (const tab of ['Browse papers', 'Attendance', 'Upload']) {
        await page.click(`button.nav-link:has-text("${tab}")`);
        for (const wantDark of [false, true]) {
          const isDark = await page.locator('.app-shell').evaluate((el) => el.classList.contains('dark-theme'));
          if (isDark !== wantDark) await page.click('button.theme-button');

          const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
          assert.equal(overflow, false, `Horizontal overflow on ${tab} (${wantDark ? 'dark' : 'light'}) at 375x812`);
          await assertNo3D(page);

          if (tab === 'Attendance' && !wantDark) {
            await assertElementsContrast(
              page,
              ['h1', '.attendance-page h2', '.att-card h3', '.att-card h4', '.att-card label', '.att-metric-label'],
              4.5,
              'Light-mode Attendance (375x812)',
            );
          }
        }
      }
      ctx.assertClean();
    },
  );
});

test('T4-06: Resilient Error & Recovery Journey (Corrupted Storage + Invalid Login)', async () => {
  await withBrowserPage(
    {
      baseUrl: env.baseUrl,
      config: env.config,
      ignoredHttpErrors: ['/api/erp/attendance'],
      ignoreConsoleError: (text) => /Failed to load resource:.*401/i.test(text),
    },
    async (ctx) => {
      const { page } = ctx;
      await gotoApp(page, env.baseUrl, {
        beforeLoadScript: `localStorage.setItem('dsu_attendance_target', 'broken');`,
      });
      await dismissIntro(page, 'attendance');

      const attBody = await page.locator('.app-shell').innerText();
      assert.equal(attBody.includes('NaN%'), false, 'Corrupt target must not render NaN%');
      assert.ok(attBody.includes('Goal: 75%'), 'Corrupt target must fall back to Goal: 75%');

      await page.fill('input[placeholder*="USN"]', 'INVALIDUSN123');
      await page.fill('input[type="password"]', 'badpassword');
      await page.click('button:has-text("Sync Live Attendance")');
      await page.waitForSelector('.att-alert-banner.error', { timeout: env.config.timeouts.erpApiMs });

      await page.click('.att-alert-banner.error button');
      assert.equal(await page.locator('.att-alert-banner.error').count(), 0);

      await page.click('button.nav-link:has-text("Browse papers")');
      await page.waitForSelector('.paper-card');
      ctx.assertClean();
      await assertNo3D(page);
    },
  );
});
