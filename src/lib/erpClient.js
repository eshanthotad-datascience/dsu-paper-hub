/**
 * src/lib/erpClient.js
 * Frontend Client Layer for DSU ERP Attendance Service.
 * Provides caching, sanitization, and standardized error handling.
 */

const DEFAULT_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const CACHE_KEY = 'dsu_attendance_cache';

export function sanitizeUsn(usn) {
  if (!usn || typeof usn !== 'string') return '';
  return usn.trim().toUpperCase();
}

export function isCacheValid(cachedEntry, ttlMs = DEFAULT_TTL_MS) {
  if (!cachedEntry || typeof cachedEntry !== 'object') return false;
  if (!cachedEntry.timestamp || !cachedEntry.data) return false;
  return (Date.now() - cachedEntry.timestamp) <= ttlMs;
}

export function clearAttendanceCache(storage) {
  const targets = [];
  if (storage) {
    targets.push(storage);
  } else {
    if (typeof localStorage !== 'undefined') targets.push(localStorage);
    if (typeof sessionStorage !== 'undefined') targets.push(sessionStorage);
  }

  for (const store of targets) {
    try {
      store.removeItem(CACHE_KEY);
    } catch {
      // Ignore storage access restrictions
    }
  }
}

export async function fetchAttendance(credentials, options = {}) {
  const { username, password } = credentials || {};
  const cleanUsn = sanitizeUsn(username);
  const rawPassword = password || '';
  const storage = options.storage ?? null;
  const ttlMs = options.ttlMs || DEFAULT_TTL_MS;
  const baseUrl = options.baseUrl || '';
  const apiUrl = `${baseUrl}/api/erp/attendance`;

  if (!cleanUsn || !rawPassword) {
    return {
      success: false,
      errorCode: 'VALIDATION_ERROR',
      error: 'Username and password are required'
    };
  }

  // 1. Optional caller-provided cache check (disabled by default for R4 privacy)
  if (!options.bypassCache && storage) {
    try {
      const rawCached = storage.getItem(CACHE_KEY);
      if (rawCached) {
        const cached = JSON.parse(rawCached);
        if (isCacheValid(cached, ttlMs) && cached.data?.usn === cleanUsn) {
          return { ...cached.data, fromCache: true };
        }
      }
    } catch {
      try { storage.removeItem(CACHE_KEY); } catch { /* ignore */ }
    }
  }

  // 2. Dispatch API request
  let res;
  try {
    res = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify({ username: cleanUsn, password: rawPassword }),
      signal: options.signal || (options.timeoutMs ? AbortSignal.timeout(options.timeoutMs) : undefined)
    });
  } catch (err) {
    const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    return {
      success: false,
      status: isTimeout ? 504 : 0,
      errorCode: isTimeout ? 'ERP_TIMEOUT' : 'NETWORK_ERROR',
      error: isTimeout
        ? 'DSU ERP request timed out. Please try again.'
        : 'Unable to reach the attendance service. Check your connection and try again.'
    };
  }

  let data;
  try {
    data = await res.json();
  } catch {
    data = {
      success: false,
      errorCode: res.status === 504 ? 'ERP_TIMEOUT' : res.status >= 500 ? 'ERP_UNREACHABLE' : 'ERP_ERROR',
      error: `Unexpected server response (HTTP ${res.status})`
    };
  }

  if (!res.ok || !data?.success) {
    const status = res.status;
    const errorCode =
      data?.errorCode ||
      (status === 401 ? 'INVALID_CREDENTIALS' : status === 504 ? 'ERP_TIMEOUT' : status === 502 ? 'ERP_UNREACHABLE' : 'ERP_ERROR');
    return {
      ...(data && typeof data === 'object' ? data : {}),
      success: false,
      status,
      errorCode,
      error: data?.error || `Request failed with status ${status}`
    };
  }

  // 3. Cache only when caller explicitly supplied a storage handle
  if (storage) {
    try {
      storage.setItem(CACHE_KEY, JSON.stringify({
        timestamp: Date.now(),
        data
      }));
    } catch {
      // Ignore storage quota errors
    }
  }

  return data;
}

export default {
  CACHE_KEY,
  sanitizeUsn,
  isCacheValid,
  clearAttendanceCache,
  fetchAttendance
};
