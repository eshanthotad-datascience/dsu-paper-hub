/**
 * src/lib/erpClient.js
 * Frontend Client Layer for DSU ERP Attendance Service.
 * Provides caching, sanitization, and standardized error handling.
 */

const DEFAULT_TTL_MS = 15 * 60 * 1000; // 15 minutes
const DEFAULT_TIMEOUT_MS = 30000; // 30 seconds (above server 26s proxy timeout)
export const CACHE_KEY = 'dsu_attendance_cache';

const HTTP_ERROR_DEFAULTS = {
  400: {
    errorCode: 'VALIDATION_ERROR',
    error: 'Invalid request. Please check your USN and password.'
  },
  401: {
    errorCode: 'INVALID_CREDENTIALS',
    error: 'Invalid USN or DSU ERP password. Please check your credentials and try again.'
  },
  429: {
    errorCode: 'RATE_LIMITED',
    error: 'Too many login attempts. Please wait a moment and try again.'
  },
  500: {
    errorCode: 'ERP_ERROR',
    error: 'Attendance service encountered an internal error. Please try again later.'
  },
  502: {
    errorCode: 'ERP_UNREACHABLE',
    error: 'DSU ERP service is temporarily unavailable. Please try again shortly.'
  },
  503: {
    errorCode: 'ERP_UNREACHABLE',
    error: 'DSU ERP service is temporarily unavailable. Please try again shortly.'
  },
  504: {
    errorCode: 'ERP_TIMEOUT',
    error: 'The server timed out while connecting to DSU ERP. Please try again.'
  }
};

function normalizeNonJsonFailure(status, rawText) {
  if (status === 504 || /FUNCTION_INVOCATION_TIMEOUT/i.test(rawText || '')) {
    return {
      success: false,
      status: 504,
      errorCode: 'ERP_TIMEOUT',
      error: 'The server timed out while connecting to DSU ERP. Please try again.'
    };
  }
  if (status === 502 || status === 503) {
    return {
      success: false,
      status,
      errorCode: 'ERP_UNREACHABLE',
      error: 'DSU ERP service is temporarily unavailable. Please try again shortly.'
    };
  }
  if (status >= 200 && status < 300) {
    return {
      success: false,
      status: 502,
      errorCode: 'ERP_PROXY_ERROR',
      error: 'Received an invalid response from the attendance service.'
    };
  }
  const fallback = HTTP_ERROR_DEFAULTS[status] || {
    errorCode: status >= 500 ? 'ERP_UNREACHABLE' : 'ERP_ERROR',
    error: 'Unable to process the attendance server response. Please try again.'
  };
  return {
    success: false,
    status,
    errorCode: fallback.errorCode,
    error: fallback.error
  };
}

export function sanitizeUsn(usn) {
  if (!usn || typeof usn !== 'string') return '';
  return usn.trim().toUpperCase();
}

export function isCacheValid(cachedEntry, ttlMs = DEFAULT_TTL_MS) {
  if (!cachedEntry || typeof cachedEntry !== 'object') return false;
  if (!cachedEntry.timestamp || !cachedEntry.data) return false;
  if (typeof ttlMs !== 'number' || Number.isNaN(ttlMs) || ttlMs <= 0) return false;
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
  const rawTtl = options.ttlMs ?? DEFAULT_TTL_MS;
  const ttlMs = typeof rawTtl === 'number' && Number.isFinite(rawTtl) && rawTtl >= 0
    ? rawTtl
    : DEFAULT_TTL_MS;
  const baseUrl = options.baseUrl || '';
  const apiUrl = `${baseUrl}/api/erp/attendance`;

  if (!cleanUsn || typeof rawPassword !== 'string' || !rawPassword.trim()) {
    return {
      success: false,
      status: 400,
      errorCode: 'VALIDATION_ERROR',
      error: 'Username and password are required'
    };
  }

  // 1. Optional caller-provided cache check (disabled by default for R4 privacy)
  if (!options.bypassCache && storage && ttlMs > 0) {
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

  // 2. Dispatch API request with unified AbortController timeout + external signal support
  const timeoutMs = options.timeoutMs !== undefined ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const externalSignal = options.signal;
  let timedOut = false;
  let timeoutId = null;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      return {
        success: false,
        status: 0,
        errorCode: 'ABORTED',
        error: 'Attendance sync request was cancelled.'
      };
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  let res;
  let rawText;
  try {
    res = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify({ username: cleanUsn, password: rawPassword }),
      signal: controller.signal
    });
    rawText = await res.text();
  } catch (err) {
    if (timedOut || err?.name === 'TimeoutError') {
      return {
        success: false,
        status: 504,
        errorCode: 'ERP_TIMEOUT',
        error: 'The server timed out while connecting to DSU ERP. Please try again.'
      };
    }
    if (err?.name === 'AbortError' || controller.signal.aborted) {
      return {
        success: false,
        status: 0,
        errorCode: 'ABORTED',
        error: 'Attendance sync request was cancelled.'
      };
    }
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    return {
      success: false,
      status: 0,
      errorCode: 'NETWORK_ERROR',
      error: isOffline
        ? 'You appear to be offline. Check your internet connection and try again.'
        : 'Unable to reach the attendance service. Check your connection and try again.'
    };
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }

  let data = null;
  let isJson = false;
  if (rawText && rawText.trim()) {
    try {
      const parsed = JSON.parse(rawText);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        data = parsed;
        isJson = true;
      }
    } catch {
      isJson = false;
    }
  }

  if (!isJson) {
    return normalizeNonJsonFailure(res.status, rawText);
  }

  if (!res.ok || !data?.success) {
    const status = res.status;
    const fallback = HTTP_ERROR_DEFAULTS[status] || {
      errorCode: 'ERP_ERROR',
      error: status >= 200 && status < 300
        ? 'Attendance sync failed. Please try again.'
        : `Request failed with status ${status}`
    };
    const errorCode =
      typeof data?.errorCode === 'string' && data.errorCode.trim()
        ? data.errorCode
        : fallback.errorCode;
    const error =
      typeof data?.error === 'string' && data.error.trim()
        ? data.error
        : fallback.error;
    return {
      ...data,
      success: false,
      status,
      errorCode,
      error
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
