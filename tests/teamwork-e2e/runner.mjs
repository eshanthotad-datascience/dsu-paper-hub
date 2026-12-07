import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from 'node:test';
import { spec } from 'node:test/reporters';
import { DEFAULT_LOCAL_MOCK_TOKEN, DEFAULT_LIVE_URL, normalizeBaseUrl } from './lib/config.mjs';
import { startMockServer } from './lib/mock-server.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TIER_FILES = {
  1: path.join(__dirname, 'tier1-features.test.mjs'),
  2: path.join(__dirname, 'tier2-boundaries.test.mjs'),
  3: path.join(__dirname, 'tier3-pairwise.test.mjs'),
  4: path.join(__dirname, 'tier4-scenarios.test.mjs'),
};

function parseArgs(argv) {
  const opts = {
    mode: null,
    target: null,
    tier: 'all',
    bail: false,
  };
  for (const arg of argv) {
    if (arg.startsWith('--mode=')) {
      opts.mode = arg.slice('--mode='.length).trim().toLowerCase();
    } else if (arg.startsWith('--target=')) {
      opts.target = arg.slice('--target='.length).trim();
    } else if (arg.startsWith('--tier=')) {
      opts.tier = arg.slice('--tier='.length).trim().toLowerCase();
    } else if (arg === '--bail') {
      opts.bail = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node tests/teamwork-e2e/runner.mjs [--mode=mock|live] [--target=<url>] [--tier=1|2|3|4|all] [--bail]',
      );
      process.exit(0);
    }
  }
  return opts;
}

function resolveTierFiles(tierArg) {
  if (!tierArg || tierArg === 'all') {
    return [TIER_FILES[1], TIER_FILES[2], TIER_FILES[3], TIER_FILES[4]];
  }
  const selected = tierArg
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((key) => {
      const file = TIER_FILES[key];
      if (!file) throw new Error(`Unknown --tier="${key}". Expected 1, 2, 3, 4, or all.`);
      return file;
    });
  return selected;
}

async function main() {
  const cli = parseArgs(process.argv.slice(2));
  const mode = cli.mode || (process.env.TEST_MODE || 'mock').trim().toLowerCase();
  if (mode !== 'mock' && mode !== 'live') {
    throw new Error(`Invalid mode "${mode}". Expected "mock" or "live".`);
  }

  process.env.TEST_MODE = mode;
  if (cli.target) {
    process.env.TARGET_URL = normalizeBaseUrl(cli.target);
  }

  let mockServer = null;
  try {
    if (mode === 'mock' && !process.env.TARGET_URL) {
      mockServer = await startMockServer();
      process.env.TARGET_URL = mockServer.baseUrl;
      process.env.E2E_MANAGED_MOCK_SERVER = '1';
      if (!process.env.PROXY_URL) {
        process.env.PROXY_URL = mockServer.mockProxyUrl;
      }
      if (!process.env.PROXY_TOKEN) {
        process.env.PROXY_TOKEN = DEFAULT_LOCAL_MOCK_TOKEN;
      }
    } else if (mode === 'live' && !process.env.TARGET_URL) {
      process.env.TARGET_URL = DEFAULT_LIVE_URL;
    }

    const files = resolveTierFiles(cli.tier);
    console.log(
      `[teamwork-e2e] mode=${mode} target=${process.env.TARGET_URL} tier=${cli.tier} bail=${cli.bail}`,
    );

    const counts = { total: 0, passed: 0, failed: 0, skipped: 0, todo: 0 };
    const abortController = new AbortController();

    const stream = run({
      files,
      concurrency: false,
      timeout: 120000,
      signal: abortController.signal,
    });

    stream.on('test:pass', (evt) => {
      if (evt.details?.type === 'suite') return;
      counts.total += 1;
      if (evt.skip !== undefined && evt.skip !== false) {
        counts.skipped += 1;
      } else if (evt.todo !== undefined && evt.todo !== false) {
        counts.todo += 1;
      } else {
        counts.passed += 1;
      }
    });

    stream.on('test:fail', (evt) => {
      if (evt.details?.type === 'suite') return;
      counts.total += 1;
      counts.failed += 1;
      if (cli.bail && !abortController.signal.aborted) {
        abortController.abort(new Error('Bailed on first test failure'));
      }
    });

    stream.compose(spec).pipe(process.stdout);

    await new Promise((resolve) => {
      stream.on('end', resolve);
      stream.on('error', (err) => {
        console.error('[teamwork-e2e] Runner stream error:', err);
        counts.failed += 1;
        resolve();
      });
    });

    console.log(
      `[teamwork-e2e] Summary: total=${counts.total} passed=${counts.passed} failed=${counts.failed} skipped=${counts.skipped}`,
    );

    if (counts.failed > 0 || counts.total === 0) {
      process.exitCode = 1;
    } else {
      process.exitCode = 0;
    }
  } finally {
    if (mockServer) {
      await mockServer.close();
    }
  }
}

main().catch((err) => {
  console.error('[teamwork-e2e] Fatal runner error:', err);
  process.exit(1);
});
