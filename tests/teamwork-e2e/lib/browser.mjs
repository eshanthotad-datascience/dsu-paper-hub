import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '../node_modules/playwright-core/index.mjs';
import { getTestConfig } from './config.mjs';
import { createMockPapers } from './fixtures.mjs';

const SCRATCH_TMP_ROOT = path.join(os.tmpdir(), 'dsu-teamwork-e2e-tmp');

export async function withTempFolder(filesMap, fn) {
  fs.mkdirSync(SCRATCH_TMP_ROOT, { recursive: true });
  const dirPath = fs.mkdtempSync(path.join(SCRATCH_TMP_ROOT, 'folder-'));
  try {
    for (const [name, content] of Object.entries(filesMap)) {
      const target = path.join(dirPath, name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content);
    }
    return await fn(dirPath);
  } finally {
    fs.rmSync(dirPath, { recursive: true, force: true });
  }
}

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
];

export async function launchHeadlessBrowser(config = getTestConfig()) {
  const attempts = [];
  if (config.playwrightExecutablePath) {
    attempts.push({ executablePath: config.playwrightExecutablePath, headless: true });
  }
  attempts.push({ channel: 'chrome', headless: true });
  attempts.push({ channel: 'msedge', headless: true });
  for (const exe of CHROME_CANDIDATES) {
    if (fs.existsSync(exe)) {
      attempts.push({ executablePath: exe, headless: true });
    }
  }

  let lastError;
  for (const opts of attempts) {
    try {
      return await chromium.launch(opts);
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(`Unable to launch headless Chromium/Chrome/Edge: ${lastError?.message || lastError}`);
}

export function parseMultipartFields(bodyBuffer, contentType) {
  const match = /boundary=([^;\s]+)/i.exec(contentType || '');
  if (!match || !bodyBuffer) return { fields: {}, files: [] };
  const boundary = match[1].replace(/^"|"$/g, '');
  const raw = bodyBuffer.toString('latin1');
  const parts = raw.split(`--${boundary}`);
  const fields = {};
  const files = [];

  for (const part of parts) {
    if (!part || part === '--\r\n' || part === '--') continue;
    const sepIdx = part.indexOf('\r\n\r\n');
    if (sepIdx === -1) continue;
    const headerBlock = part.slice(0, sepIdx);
    const valuePart = part.slice(sepIdx + 4).replace(/\r\n$/, '');
    const nameMatch = /name="([^"]+)"/i.exec(headerBlock);
    if (!nameMatch) continue;
    const name = nameMatch[1];
    const fileMatch = /filename="([^"]*)"/i.exec(headerBlock);
    if (fileMatch) {
      const ctMatch = /Content-Type:\s*([^\r\n]+)/i.exec(headerBlock);
      files.push({
        field: name,
        filename: fileMatch[1],
        contentType: ctMatch ? ctMatch[1].trim() : 'application/octet-stream',
        size: Buffer.byteLength(valuePart, 'latin1'),
      });
    } else {
      fields[name] = Buffer.from(valuePart, 'latin1').toString('utf8');
    }
  }
  return { fields, files };
}

export async function withBrowserPage(options, fn) {
  if (typeof options === 'function') {
    fn = options;
    options = {};
  }

  const config = options.config || getTestConfig();
  const baseUrl = options.baseUrl || config.targetUrl;
  const browser = await launchHeadlessBrowser(config);
  const contextOptions = {};
  if (options.viewport) contextOptions.viewport = options.viewport;
  if (options.permissions) contextOptions.permissions = options.permissions;

  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();

  const pageerrors = [];
  const consoleErrors = [];
  const failedRequests = [];
  const ignoredHttpErrors = options.ignoredHttpErrors || [];
  const capturedUploadRequests = [];
  const capturedPapersRequests = [];

  page.on('pageerror', (err) => {
    pageerrors.push(err.message || String(err));
  });

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      if (options.ignoreConsoleError && options.ignoreConsoleError(text)) return;
      consoleErrors.push(text);
    }
  });

  page.on('requestfailed', (req) => {
    const url = req.url();
    const errText = req.failure()?.errorText || 'requestfailed';
    if (url.includes('eshxxn-intro.mp4') && errText === 'net::ERR_ABORTED') return;
    if (options.ignoreFailedRequest && options.ignoreFailedRequest(url, errText)) return;
    failedRequests.push({ url, status: 0, errorText: errText });
  });

  page.on('response', (res) => {
    const status = res.status();
    if (status >= 400) {
      const url = res.url();
      if (ignoredHttpErrors.some((check) => (typeof check === 'function' ? check(url, status) : url.includes(check)))) {
        return;
      }
      failedRequests.push({ url, status, errorText: `HTTP ${status}` });
    }
  });

  if (config.isMock || options.forceMockRoutes) {
    const mockPapersTotal = options.supabasePapersCount ?? 0;
    const mockPapersData = mockPapersTotal > 0 ? createMockPapers(mockPapersTotal) : [];

    await context.route('**/*.supabase.co/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());

      if (url.pathname.includes('/rest/v1/papers')) {
        capturedPapersRequests.push(url.href);
        if (options.supabasePapersStatus && options.supabasePapersStatus >= 400) {
          return route.fulfill({
            status: options.supabasePapersStatus,
            contentType: 'application/json',
            body: JSON.stringify({ message: 'Simulated Supabase papers failure' }),
          });
        }
        const offset = Number.parseInt(url.searchParams.get('offset') || '0', 10) || 0;
        const limit = Number.parseInt(url.searchParams.get('limit') || '1000', 10) || 1000;
        const slice = mockPapersData.slice(offset, offset + limit);
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(slice),
        });
      }

      if (url.pathname.includes('/rest/v1/rpc/record_site_visit')) {
        if (options.siteVisitStatus && options.siteVisitStatus >= 400) {
          return route.fulfill({
            status: options.siteVisitStatus,
            contentType: 'application/json',
            body: JSON.stringify({ message: 'RPC unavailable' }),
          });
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(options.siteVisitCount ?? 1512),
        });
      }

      if (url.pathname.includes('/functions/v1/upload-paper')) {
        const parsed = parseMultipartFields(req.postDataBuffer(), req.headers()['content-type']);
        capturedUploadRequests.push(parsed);
        if (options.uploadStatus && options.uploadStatus >= 400) {
          return route.fulfill({
            status: options.uploadStatus,
            contentType: 'application/json',
            body: JSON.stringify(
              options.uploadErrorBody || {
                success: false,
                error: 'Google Drive OAuth token expired or invalid_grant.',
              },
            ),
          });
        }
        const count = parsed.files.length || 1;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            count,
            message: `${count} paper${count === 1 ? '' : 's'} uploaded successfully.`,
          }),
        });
      }

      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: '{}',
      });
    });

    await context.route('**/fonts.googleapis.com/**', async (route) => {
      await route.fulfill({ status: 200, contentType: 'text/css', body: '' });
    });

    await context.route('**/fonts.gstatic.com/**', async (route) => {
      await route.fulfill({ status: 200, contentType: 'font/woff2', body: '' });
    });

    if (options.introVideoStatus && options.introVideoStatus >= 400) {
      await context.route('**/eshxxn-intro.mp4', async (route) => {
        await route.fulfill({
          status: options.introVideoStatus,
          contentType: 'text/plain',
          body: 'Not Found',
        });
      });
    }

    if (options.erpHandler) {
      await context.route('**/api/erp/attendance', options.erpHandler);
    }
  }

  try {
    return await fn({
      browser,
      context,
      page,
      baseUrl,
      config,
      pageerrors,
      consoleErrors,
      failedRequests,
      capturedUploadRequests,
      capturedPapersRequests,
      assertClean() {
        assert.deepEqual(pageerrors, [], `Expected 0 pageerrors, got: ${JSON.stringify(pageerrors)}`);
        assert.deepEqual(consoleErrors, [], `Expected 0 consoleErrors, got: ${JSON.stringify(consoleErrors)}`);
        assert.deepEqual(failedRequests, [], `Expected 0 failedRequests, got: ${JSON.stringify(failedRequests)}`);
      },
    });
  } finally {
    await page.close().catch(() => {});
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

export async function gotoApp(page, baseUrl, options = {}) {
  if (options.beforeLoadScript) {
    await page.addInitScript(options.beforeLoadScript);
  }
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: options.timeoutMs || 20000 });
  await page.waitForSelector('#root > *', { timeout: options.timeoutMs || 15000 });
}

export async function dismissIntro(page, target = 'hub') {
  const selector = target === 'attendance' ? 'button.intro-attendance' : 'button.intro-enter';
  await page.waitForSelector(selector, { timeout: 10000 });
  await page.click(selector);
  await page.waitForSelector('header .nav-link', { timeout: 10000 });
}

export async function assertNo3D(page) {
  const metrics = await page.evaluate(() => {
    const canvases = document.querySelectorAll('canvas').length;
    let matrix3dCount = 0;
    let perspectiveCount = 0;
    for (const el of document.querySelectorAll('*')) {
      const st = getComputedStyle(el);
      if (st.transform && st.transform.includes('matrix3d')) matrix3dCount += 1;
      if (st.perspective && st.perspective !== 'none' && st.perspective !== '0px') perspectiveCount += 1;
      if (st.transformStyle === 'preserve-3d') perspectiveCount += 1;
    }
    return { canvases, matrix3dCount, perspectiveCount };
  });
  assert.equal(metrics.canvases, 0, `Expected 0 <canvas> elements (non-3D 2D UI), found ${metrics.canvases}`);
  assert.equal(metrics.matrix3dCount, 0, `Expected 0 matrix3d transforms, found ${metrics.matrix3dCount}`);
  assert.equal(metrics.perspectiveCount, 0, `Expected 0 3D perspective/preserve-3d styles, found ${metrics.perspectiveCount}`);
}

export function parseRgba(str) {
  const m = /rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)/i.exec(str || '');
  if (!m) return null;
  return {
    r: Number(m[1]),
    g: Number(m[2]),
    b: Number(m[3]),
    a: m[4] === undefined ? 1 : Number(m[4]),
  };
}

function relativeLuminance({ r, g, b }) {
  const toLinear = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

export function contrastRatio(fg, bg) {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function blendColorOver(top, bottom) {
  const a = top.a ?? 1;
  if (a >= 0.999) return { r: top.r, g: top.g, b: top.b, a: 1 };
  return {
    r: top.r * a + bottom.r * (1 - a),
    g: top.g * a + bottom.g * (1 - a),
    b: top.b * a + bottom.b * (1 - a),
    a: 1,
  };
}

export async function getElementContrast(page, selector) {
  const raw = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const elStyle = getComputedStyle(el);
    const fgStr = elStyle.color;
    const fontSize = Number.parseFloat(elStyle.fontSize) || 16;
    const layers = [];
    let cur = el;
    while (cur) {
      const cst = getComputedStyle(cur);
      const bg = cst.backgroundColor;
      const bgImg = cst.backgroundImage;
      const m = /rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)/i.exec(bg);
      const alpha = m ? (m[4] === undefined ? 1 : Number(m[4])) : 0;

      if (alpha <= 0.1 && bgImg && bgImg !== 'none' && /(?:linear|radial|conic)-gradient\(/i.test(bgImg)) {
        const stops = bgImg.match(/rgba?\(\s*[\d.]+\s*[,\s]\s*[\d.]+\s*[,\s]\s*[\d.]+(?:\s*[,/]\s*[\d.]+)?\s*\)/gi);
        if (stops && stops.length > 0) {
          layers.push({ type: 'gradient', stops });
        }
      } else if (m && alpha > 0.1) {
        if (bgImg && bgImg !== 'none' && /(?:linear|radial|conic)-gradient\(/i.test(bgImg)) {
          const stops = bgImg.match(/rgba?\(\s*[\d.]+\s*[,\s]\s*[\d.]+\s*[,\s]\s*[\d.]+(?:\s*[,/]\s*[\d.]+)?\s*\)/gi);
          if (stops && stops.length > 0) {
            layers.push({ type: 'gradient', stops });
          }
        }
        layers.push({ type: 'solid', color: bg, alpha });
        if (alpha >= 0.99) {
          break;
        }
      }
      cur = cur.parentElement;
    }
    return { fgStr, fontSize, text: el.textContent?.trim() || '', layers };
  }, selector);

  if (!raw) return null;
  const fg = parseRgba(raw.fgStr);
  if (!fg) return null;

  let candidateBgs = [{ r: 255, g: 255, b: 255, a: 1 }];
  for (let i = raw.layers.length - 1; i >= 0; i -= 1) {
    const layer = raw.layers[i];
    if (layer.type === 'solid') {
      const solid = parseRgba(layer.color);
      if (solid) {
        candidateBgs = candidateBgs.map((bg) => blendColorOver(solid, bg));
      }
    } else if (layer.type === 'gradient') {
      const parsedStops = layer.stops.map(parseRgba).filter(Boolean);
      if (parsedStops.length > 0) {
        const nextBgs = [];
        for (const baseBg of candidateBgs) {
          for (const stop of parsedStops) {
            nextBgs.push(blendColorOver(stop, baseBg));
          }
        }
        candidateBgs = nextBgs;
      }
    }
  }

  let minRatio = Number.POSITIVE_INFINITY;
  let worstBg = candidateBgs[0];
  for (const bg of candidateBgs) {
    const effFg = fg.a < 0.999 ? blendColorOver(fg, bg) : fg;
    const ratio = contrastRatio(effFg, bg);
    if (ratio < minRatio) {
      minRatio = ratio;
      worstBg = bg;
    }
  }

  const bgStr = `rgb(${Math.round(worstBg.r)}, ${Math.round(worstBg.g)}, ${Math.round(worstBg.b)})`;
  return {
    fgStr: raw.fgStr,
    bgStr,
    fontSize: raw.fontSize,
    text: raw.text,
    ratio: minRatio,
  };
}

export async function assertElementsContrast(page, selectors, minRatio = 4.5, contextLabel = '') {
  for (const selector of selectors) {
    const info = await getElementContrast(page, selector);
    assert.ok(info, `${contextLabel ? `${contextLabel}: ` : ''}Expected visible element for contrast check: ${selector}`);
    const ratio = info.ratio ?? contrastRatio(parseRgba(info.fgStr), parseRgba(info.bgStr));
    assert.ok(
      ratio >= minRatio,
      `${contextLabel ? `${contextLabel} ` : ''}"${selector}" contrast too low (${ratio.toFixed(2)}:1 < ${minRatio}:1; fg=${info.fgStr}, bg=${info.bgStr})`,
    );
  }
}
