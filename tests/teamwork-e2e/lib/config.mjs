import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const SUITE_ROOT = path.resolve(__dirname, '..');
export const REPO_ROOT = path.resolve(SUITE_ROOT, '..', '..');
export const DIST_DIR = path.join(REPO_ROOT, 'dist');

export const DEFAULT_LIVE_URL = 'https://dsu-paper-hub-l31l.vercel.app';
export const DEFAULT_LOCAL_MOCK_TOKEN = 'teamwork-e2e-mock-proxy-token';

export function normalizeBaseUrl(raw) {
  if (!raw || typeof raw !== 'string') return '';
  return raw.trim().replace(/\/+$/, '');
}

export function getTestConfig() {
  const rawMode = (process.env.TEST_MODE || 'mock').trim().toLowerCase();
  if (rawMode !== 'mock' && rawMode !== 'live') {
    throw new Error(`Invalid TEST_MODE="${rawMode}". Expected "mock" or "live".`);
  }

  const mode = rawMode;
  const envTarget = normalizeBaseUrl(process.env.TARGET_URL || '');
  const targetUrl = envTarget || (mode === 'live' ? DEFAULT_LIVE_URL : '');
  const proxyUrl = normalizeBaseUrl(process.env.PROXY_URL || '');
  const proxyToken = (process.env.PROXY_TOKEN || '').trim();
  const playwrightExecutablePath = (process.env.PLAYWRIGHT_EXECUTABLE_PATH || '').trim();

  return {
    mode,
    isMock: mode === 'mock',
    isLive: mode === 'live',
    targetUrl,
    hasExternalTarget: Boolean(envTarget),
    proxyUrl,
    proxyToken,
    playwrightExecutablePath,
    credentials: {
      username: (process.env.E2E_ERP_USN || '26UGENG2233').trim(),
      password: process.env.E2E_ERP_PASSWORD || '0I6#6@4X50',
      expectedStudentName: 'ADARSH VIDYADHAR SATWAR',
    },
    timeouts: {
      navigationMs: 20000,
      actionMs: 12000,
      erpApiMs: 28000,
      healthMs: 5000,
    },
  };
}
