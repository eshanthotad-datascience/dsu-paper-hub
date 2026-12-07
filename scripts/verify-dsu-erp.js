#!/usr/bin/env node
/**
 * scripts/verify-dsu-erp.js
 * Standalone Automated Verification CLI for Dayananda Sagar University (DSU) ERP
 *
 * Supports:
 * - Default credentials: USN 26UGENG2182, password from $DSU_PASSWORD or 6$0$75659N
 * - Flag parsing: --usn, --password, --base-url, --proxy, --proxy-url, --proxy-token, --timeout, --json, --help
 * - Native ESM, zero external npm dependencies
 */

import process from 'node:process';
import { authenticateDsuErp, fetchAttendanceHtml, parseAttendanceHtml } from '../api/erp/attendance.js';

export function parseCliArgs(args) {
  const options = {
    usn: '26UGENG2182',
    password: process.env.DSU_PASSWORD !== undefined ? process.env.DSU_PASSWORD : '6$0$75659N',
    baseUrl: process.env.DSU_ERP_BASE_URL || process.env.E2E_MOCK_BASE_URL || 'https://ums.mydsi.org',
    useProxy: false,
    proxyUrl: (process.env.DSU_ERP_PROXY_URL || '').trim(),
    proxyToken: (process.env.DSU_ERP_PROXY_TOKEN || '').trim(),
    timeoutMs: 15000,
    json: false,
    help: false
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg.startsWith('--usn=')) {
      options.usn = arg.substring(6).trim();
    } else if (arg.startsWith('--password=')) {
      options.password = arg.substring(11);
    } else if (arg.startsWith('--base-url=')) {
      options.baseUrl = arg.substring(11).trim();
    } else if (arg === '--proxy') {
      options.useProxy = true;
    } else if (arg.startsWith('--proxy-url=')) {
      options.useProxy = true;
      options.proxyUrl = arg.substring(12).trim();
    } else if (arg.startsWith('--proxy-token=')) {
      options.proxyToken = arg.substring(14).trim();
    } else if (arg.startsWith('--timeout=')) {
      options.timeoutMs = parseInt(arg.substring(10), 10) || 15000;
    } else if (arg === '--json') {
      options.json = true;
    }
  }

  return options;
}

export function printHelp() {
  console.log(`
DSU Paper Hub - Standalone ERP Verification CLI

USAGE:
  node scripts/verify-dsu-erp.js [options]

OPTIONS:
  --usn=<USN>            Student USN (default: 26UGENG2182)
  --password=<PWD>       Portal password (default: $DSU_PASSWORD or 6$0$75659N)
  --base-url=<URL>       Target ERP Base URL
  --proxy                Verify via proxy ($DSU_ERP_PROXY_URL or --proxy-url)
  --proxy-url=<URL>      Proxy base URL (implies --proxy)
  --proxy-token=<TOKEN>  Proxy X-Proxy-Token header (default: $DSU_ERP_PROXY_TOKEN)
  --timeout=<MS>         Request timeout in milliseconds (default: 15000)
  --json                 Emit machine-readable JSON output
  -h, --help             Show this help message
`);
}

export async function runCli(argv = process.argv.slice(2)) {
  const options = parseCliArgs(argv);

  if (options.help) {
    printHelp();
    return 0;
  }

  if (options.password === undefined || options.password === null || options.password.trim() === '') {
    if (options.json) {
      console.log(JSON.stringify({ success: false, error: 'Password is required' }));
    } else {
      console.error('Error: Password is required');
    }
    return 1;
  }

  if (!options.usn || options.usn.trim() === '') {
    if (options.json) {
      console.log(JSON.stringify({ success: false, error: 'USN is required' }));
    } else {
      console.error('Error: USN is required');
    }
    return 1;
  }

  try {
    let parsed;
    let timetable = null;
    let semester = null;
    let fetchedAt = null;

    if (options.useProxy) {
      if (!options.proxyUrl) {
        const msg = 'Proxy URL is required when --proxy is enabled (use --proxy-url=<URL> or DSU_ERP_PROXY_URL)';
        if (options.json) {
          console.log(JSON.stringify({ success: false, error: msg }));
        } else {
          console.error(`Error: ${msg}`);
        }
        return 1;
      }

      const proxyEndpoint = `${options.proxyUrl.replace(/\/+$/, '')}/api/erp/attendance`;
      const headers = {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      };
      if (options.proxyToken) {
        headers['X-Proxy-Token'] = options.proxyToken;
      }

      const proxyTimeout = Math.max(options.timeoutMs, 26000);
      const res = await fetch(proxyEndpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ username: options.usn.trim(), password: options.password }),
        signal: AbortSignal.timeout(proxyTimeout),
      });

      const rawText = await res.text();
      let data = null;
      try {
        data = rawText ? JSON.parse(rawText) : null;
      } catch {
        data = null;
      }

      if (!res.ok || !data || typeof data !== 'object' || Array.isArray(data) || !data.success) {
        const errMsg = data?.error || `Proxy request failed (HTTP ${res.status})`;
        if (options.json) {
          console.log(JSON.stringify({ success: false, statusCode: res.status, errorCode: data?.errorCode || 'ERP_PROXY_ERROR', error: errMsg }));
        } else {
          console.error(`[ERROR] Proxy verification failed (${res.status}): ${errMsg}`);
        }
        return 1;
      }

      parsed = data;
      timetable = data.timetable || null;
      semester = data.semester || null;
      fetchedAt = data.fetchedAt || null;
    } else {
      const authResult = await authenticateDsuErp(options.usn, options.password, {
        baseUrl: options.baseUrl,
        timeoutMs: options.timeoutMs
      });

      if (!authResult.success) {
        if (options.json) {
          console.log(JSON.stringify({ success: false, errorCode: authResult.errorCode, error: authResult.error || 'Authentication failed' }));
        } else {
          console.error(`[ERROR] Authentication failed: ${authResult.error || 'Invalid Username or Password'}`);
        }
        return 1;
      }

      const html = await fetchAttendanceHtml(authResult.cookieHeader, {
        baseUrl: options.baseUrl,
        timeoutMs: options.timeoutMs
      });

      parsed = parseAttendanceHtml(html, options.usn);
    }

    if (options.json) {
      console.log(JSON.stringify({
        success: true,
        verified: true,
        studentName: parsed.studentName,
        usn: parsed.usn,
        overall: parsed.overall,
        subjects: parsed.subjects,
        ...(timetable !== null ? { timetable } : {}),
        ...(semester !== null ? { semester } : {}),
        ...(fetchedAt !== null ? { fetchedAt } : {}),
      }, null, 2));
    } else {
      console.log(`[SUCCESS] DSU ERP Verification Passed`);
      console.log(`Authenticated successfully as ${parsed.studentName} (${parsed.usn})`);
      console.log(`Overall Attendance: ${parsed.overall.percentage}% (${parsed.overall.attended}/${parsed.overall.conducted})`);
      console.log(`Enrolled Subjects (${parsed.subjects.length}):`);
      for (const s of parsed.subjects) {
        console.log(` - [${s.code}] ${s.name}: ${s.percentage}% (${s.attended}/${s.conducted}) [${s.slotType}]`);
      }
    }
    return 0;
  } catch (err) {
    if (options.json) {
      console.log(JSON.stringify({ success: false, error: err.message }));
    } else {
      console.error(`[ERROR] ${err.message}`);
    }
    return 1;
  }
}

// Direct execution guard
const isMain = process.argv[1] && (
  process.argv[1].endsWith('verify-dsu-erp.js') ||
  process.argv[1].endsWith('verify-dsu-erp')
);

if (isMain) {
  runCli().then((code) => {
    process.exit(code);
  }).catch((err) => {
    console.error(`[FATAL] ${err.message}`);
    process.exit(1);
  });
}
