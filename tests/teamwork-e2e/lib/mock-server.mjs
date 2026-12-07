import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_LOCAL_MOCK_TOKEN, DIST_DIR } from './config.mjs';
import {
  createAttendancePayload,
  createEmptyTimetablePayload,
  createEvenSemesterPayload,
  createSpecialCharsPayload,
  createZeroConductedPayload,
} from './fixtures.mjs';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mp4': 'video/mp4',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Proxy-Token, X-Mock-Scenario',
    ...extraHeaders,
  });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function resolveErpScenarioResponse(scenario, body) {
  switch (scenario) {
    case '504-empty':
      return { raw: true, status: 504, headers: { 'Content-Type': 'text/plain' }, body: '' };
    case '504-timeout':
    case 'timeout':
      return {
        status: 504,
        data: { success: false, errorCode: 'ERP_TIMEOUT', error: 'DSU ERP server timed out.' },
      };
    case '502-html':
      return {
        raw: true,
        status: 502,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
        body: '<html><head><title>502 Bad Gateway</title></head><body><h1>502 Bad Gateway</h1></body></html>',
      };
    case '502-proxy-error':
      return {
        status: 502,
        data: { success: false, errorCode: 'ERP_PROXY_ERROR', error: 'Upstream ERP proxy returned invalid response.' },
      };
    case '502-unreachable':
      return {
        status: 502,
        data: { success: false, errorCode: 'ERP_UNREACHABLE', error: 'Unable to reach DSU ERP proxy.' },
      };
    case '502-parse-error':
    case 'missing-table':
    case 'missing-asp-tokens':
      return {
        status: 502,
        data: {
          success: false,
          errorCode: 'ERP_PARSE_ERROR',
          error:
            scenario === 'missing-asp-tokens'
              ? 'Missing ASP.NET __VIEWSTATE / __EVENTVALIDATION tokens in ERP login page.'
              : 'Expected #tblAttendance table missing in ERP response.',
        },
      };
    case '401-expired':
    case 'session-expired':
      return {
        status: 401,
        data: { success: false, errorCode: 'SESSION_EXPIRED', error: 'ERP session expired while fetching attendance.' },
      };
    case 'even-sem':
      return { status: 200, data: createEvenSemesterPayload() };
    case 'zero-conducted':
      return { status: 200, data: createZeroConductedPayload() };
    case 'special-chars':
      return { status: 200, data: createSpecialCharsPayload() };
    case 'empty-timetable':
      return { status: 200, data: createEmptyTimetablePayload() };
    case 'redirect-changepass':
    case 'redirect-302':
      return { status: 200, data: createAttendancePayload({ redirectHandled: true }) };
    case 'colspan-total':
      return {
        status: 200,
        data: createAttendancePayload({
          overall: {
            conducted: 80,
            attended: 64,
            absent: 16,
            noAttendance: 2,
            pending: 1,
            totalSlots: 83,
            percentage: 80.0,
          },
        }),
      };
    default:
      break;
  }

  const username = String(body?.username || '').trim();
  const password = String(body?.password || '');

  if ((username === '26UGENG2233' && password === '0I6#6@4X50') || username === 'MOCK_VALID') {
    return { status: 200, data: createAttendancePayload() };
  }

  return {
    status: 401,
    data: {
      success: false,
      errorCode: 'INVALID_CREDENTIALS',
      error: 'Invalid USN or password. Please verify your DSU ERP credentials.',
    },
  };
}

export async function startMockServer(options = {}) {
  const distDir = options.distDir || DIST_DIR;
  if (!fs.existsSync(distDir) || !fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error(
      `Static build directory not found at "${distDir}". Run "npm run build" before starting mock E2E tests.`,
    );
  }

  const state = {
    nextErpOverride: null,
    proxyToken: options.proxyToken || DEFAULT_LOCAL_MOCK_TOKEN,
    erpRequestCount: 0,
    proxyRequestCount: 0,
  };

  const server = http.createServer(async (req, res) => {
    const rawUrl = req.url || '/';
    const parsed = new URL(rawUrl, 'http://127.0.0.1');
    const pathname = parsed.pathname;

    // CORS preflight
    if (req.method === 'OPTIONS' && (pathname === '/api/erp/attendance' || pathname.startsWith('/mock-proxy'))) {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-Proxy-Token, X-Mock-Scenario',
      });
      res.end();
      return;
    }

    // Mock Proxy endpoints: /mock-proxy/health, /mock-proxy/test-erp, /mock-proxy/api/erp/attendance
    if (pathname === '/mock-proxy/health') {
      return sendJson(res, 200, { status: 'ok', service: 'dsu-erp-proxy-mock' });
    }

    if (pathname === '/mock-proxy/test-erp') {
      return sendJson(res, 200, { reachable: true, status: 200, elapsedMs: 95, hasAspTokens: true });
    }

    if (pathname === '/mock-proxy/api/erp/attendance') {
      state.proxyRequestCount += 1;
      if (req.method !== 'POST') {
        return sendJson(res, 405, { success: false, errorCode: 'METHOD_NOT_ALLOWED', error: 'Method Not Allowed' }, { Allow: 'POST' });
      }
      const token = req.headers['x-proxy-token'] || '';
      if (state.proxyToken && token !== state.proxyToken) {
        return sendJson(res, 401, { success: false, errorCode: 'UNAUTHORIZED_PROXY', error: 'Invalid X-Proxy-Token' });
      }
      const rawBody = await readBody(req);
      let body;
      try {
        body = rawBody ? JSON.parse(rawBody) : {};
      } catch {
        return sendJson(res, 400, { success: false, errorCode: 'INVALID_JSON', error: 'Invalid JSON request body' });
      }
      if (!String(body?.username || '').trim() || !String(body?.password || '').trim()) {
        return sendJson(res, 400, {
          success: false,
          errorCode: 'VALIDATION_ERROR',
          error: 'Username and password are required',
        });
      }
      const scenario = String(req.headers['x-mock-scenario'] || '');
      if (scenario === 'inner-timeout-19s') {
        return sendJson(res, 504, {
          success: false,
          errorCode: 'ERP_TIMEOUT',
          error: 'Inner proxy 19000ms budget exceeded while waiting for ums.mydsi.org',
        });
      }
      const result = resolveErpScenarioResponse(scenario, body);
      if (result.raw) {
        res.writeHead(result.status, result.headers);
        res.end(result.body);
        return;
      }
      return sendJson(res, result.status, result.data);
    }

    // Mock /api/erp/attendance endpoint
    if (pathname === '/api/erp/attendance') {
      state.erpRequestCount += 1;
      if (req.method !== 'POST') {
        return sendJson(
          res,
          405,
          { success: false, errorCode: 'METHOD_NOT_ALLOWED', error: 'Method Not Allowed' },
          { Allow: 'POST' },
        );
      }

      const rawBody = await readBody(req);
      let body;
      try {
        body = rawBody ? JSON.parse(rawBody) : {};
      } catch {
        return sendJson(res, 400, {
          success: false,
          errorCode: 'INVALID_JSON',
          error: 'Invalid JSON request body',
        });
      }

      const username = typeof body?.username === 'string' ? body.username.trim() : '';
      const password = typeof body?.password === 'string' ? body.password : '';
      if (!username || !password.trim()) {
        return sendJson(res, 400, {
          success: false,
          errorCode: 'VALIDATION_ERROR',
          error: 'Username and password are required',
        });
      }

      const headerScenario = String(req.headers['x-mock-scenario'] || '').trim();
      const scenario = headerScenario || (state.nextErpOverride ? state.nextErpOverride : '');
      if (!headerScenario && state.nextErpOverride) {
        state.nextErpOverride = null;
      }

      if (scenario === 'delay-hang') {
        const timer = setTimeout(() => {
          if (!res.writableEnded) {
            sendJson(res, 504, { success: false, errorCode: 'ERP_TIMEOUT', error: 'Outer proxy timeout exceeded' });
          }
        }, 5000);
        req.on('close', () => clearTimeout(timer));
        return;
      }

      const result = resolveErpScenarioResponse(scenario, body);
      if (result.raw) {
        res.writeHead(result.status, result.headers);
        res.end(result.body);
        return;
      }
      return sendJson(res, result.status, result.data);
    }

    // Static SPA asset serving with Range support for video
    const safeRel = path.normalize(pathname === '/' ? 'index.html' : pathname).replace(/^(\.\.[/\\])+/, '');
    let filePath = path.join(distDir, safeRel);
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(distDir, 'index.html');
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const stat = fs.statSync(filePath);
    const rangeHeader = req.headers.range;

    if (rangeHeader && stat.size > 0) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
      if (match) {
        const start = match[1] ? Number.parseInt(match[1], 10) : 0;
        const end = match[2] ? Math.min(Number.parseInt(match[2], 10), stat.size - 1) : stat.size - 1;
        if (start <= end && start < stat.size) {
          res.writeHead(206, {
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': end - start + 1,
            'Content-Type': contentType,
          });
          fs.createReadStream(filePath, { start, end }).pipe(res);
          return;
        }
      }
    }

    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stat.size,
      'Accept-Ranges': 'bytes',
    });
    fs.createReadStream(filePath).pipe(res);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    mockProxyUrl: `${baseUrl}/mock-proxy`,
    proxyToken: state.proxyToken,
    state,
    setNextErpOverride(scenario) {
      state.nextErpOverride = scenario;
    },
    async close() {
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
