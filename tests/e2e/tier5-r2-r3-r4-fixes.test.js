/**
 * tests/e2e/tier5-r2-r3-r4-fixes.test.js
 * Comprehensive automated unit & integration tests covering:
 * - R2: DSU ERP cookie merging (__Host-AntiXsrfToken), /ChangePassword.aspx redirect,
 *       error classification (504 ERP_TIMEOUT / 502 ERP_UNREACHABLE), no fake offline fallback,
 *       propagation of attendance fetch failures.
 * - R3: Timetable rowspan="2" 2-hr block parsing, combined time ranges, multiline faculty regex,
 *       dynamic Mon-Fri holiday skipping, 0.00% falsy guard, computeRemainingClasses weekday keys +
 *       Activity exclusion + multi-hour slots, matchTimetableHoursForSubject code-bridging.
 * - R4: Client storage privacy (no persistent ERP cache by default, clearAttendanceCache).
 */

import { Buffer } from 'node:buffer';
import http from 'node:http';
import process from 'node:process';
import { describe, test, expect } from './helpers/testUtils.js';
import handler, {
  authenticateDsuErp,
  classifyNetworkError,
  fetchTimeTableHtml,
  mergeCookieMaps,
  parseAttendanceHtml,
  parseCookies,
  parseTimeTableHtml,
} from '../../api/erp/attendance.js';
import {
  CACHE_KEY,
  clearAttendanceCache,
  fetchAttendance,
} from '../../src/lib/erpClient.js';
import {
  calculateOverallAttendance,
  computeRemainingClasses,
  matchTimetableHoursForSubject,
  normalizeCourseTitle,
} from '../../src/lib/attendanceCalculations.js';

const SAMPLE_TIMETABLE_HTML = `
<html><body>
<form method="post" action="./TTM_TimeTable_StudentTimeTable.aspx">
  <input type="hidden" value="VS_TOKEN_123" id="__VIEWSTATE" name="__VIEWSTATE" />
  <input type="hidden" name="__VIEWSTATEGENERATOR" id="__VIEWSTATEGENERATOR" value="C2EE9ABB" />
  <input type="hidden" value="EV_TOKEN_456" name="__EVENTVALIDATION" id="__EVENTVALIDATION" />
  <table id="sample_1">
    <thead>
      <tr><th>Time</th><th>Monday</th><th>Tuesday</th><th>Wednesday</th><th>Thursday</th><th>Friday</th><th>Saturday</th></tr>
    </thead>
    <tbody>
      <tr>
        <td>08:30 AM to 09:30 AM</td>
        <td>26EN1101 - LINEAR ALGEBRA AND DATA FOUNDATIONS<br />{Dr. ANUP KUMAR BEHERA}<br />[Classroom - A420]</td>
        <td rowspan="2">26EN1105 - ENGINEERING GRAPHICS &amp; GENERATIVE DESIGN FOR CS CLUSTER (Lab)<br />{Mr. KARTHIK S B<br />Dr. JERRIN JOY VARUGHESE<br />Dr. SHASHWATH PATIL}<br />[Laboratory - A405]</td>
        <td>26EN1105 - ENGINEERING GRAPHICS &amp; GENERATIVE DESIGN FOR CS CLUSTER<br />{Mr. KARTHIK S B}<br />[Classroom - A420]</td>
        <td>26EN1111 - ENVIRONMENTAL SCIENCE<br />{Mr. IZAAZ F}<br />[Seminar Hall - A103]</td>
        <td>26EN1110 - DESIGN STUDIO I: ENGINEERING PROBLEM SOLVING<br />{Dr. SATHYAMOORTHY B<br />Dr. OWAIS AHMAD SHAH}<br />[Classroom - A343]</td>
        <td rowspan="9">Holiday 1st Saturday</td>
      </tr>
      <tr>
        <td>09:30 AM to 10:30 AM</td>
        <td>LIBRARY-HR</td>
        <td>26EN1107 - ENGINEERING SCIENCE COURSE II FOR CS - INTRODUCTION TO C<br />{Mr. MAHENDRA}<br />[Classroom - A420]</td>
        <td></td>
        <td>26EN1102 - ENGINEERING CHEMISTRY FOR CS CLUSTER<br />{Dr. NINGARAJU.C}<br />[Classroom - A420]</td>
      </tr>
      <tr>
        <td>10:30 AM to 11:00 AM</td>
        <td colspan="5">Short Break</td>
      </tr>
      <tr>
        <td>11:00 AM to 11:50 AM</td>
        <td>26EN1102 - ENGINEERING CHEMISTRY FOR CS CLUSTER<br />{Dr. NINGARAJU.C}<br />[Classroom - A420]</td>
        <td rowspan="2">26EN1107 - ENGINEERING SCIENCE COURSE II FOR CS - INTRODUCTION TO C<br />{Mr. MAHENDRA<br />Ms. MEGHA H N}<br />[Classroom - A420]</td>
        <td></td>
        <td></td>
        <td></td>
      </tr>
      <tr>
        <td>11:50 AM to 12:40 PM</td>
        <td>26EN1110 - DESIGN STUDIO I: ENGINEERING PROBLEM SOLVING<br />{Dr. SATHYAMOORTHY B<br />Dr. MUKTI CHATURVEDI}<br />[Classroom - A420]</td>
        <td>26EN1111 - ENVIRONMENTAL SCIENCE<br />{Mr. IZAAZ F}<br />[Seminar Hall - A103]</td>
        <td>26EN1101 - LINEAR ALGEBRA AND DATA FOUNDATIONS<br />{Dr. ANUP KUMAR BEHERA}<br />[Classroom - A420]</td>
        <td>26EN1105 - ENGINEERING GRAPHICS &amp; GENERATIVE DESIGN FOR CS CLUSTER<br />{Mr. KARTHIK S B}<br />[Classroom - A420]</td>
      </tr>
      <tr>
        <td>12:40 PM to 01:30 PM</td>
        <td>OFFICE-HR</td>
        <td>26EN1101 - LINEAR ALGEBRA AND DATA FOUNDATIONS<br />{Dr. ANUP KUMAR BEHERA}<br />[Classroom - A420]</td>
        <td></td>
        <td>26EN1107 - ENGINEERING SCIENCE COURSE II FOR CS - INTRODUCTION TO C<br />{Mr. MAHENDRA}<br />[Classroom - A420]</td>
        <td>26EN1112 - INDIAN CONSTITUTION &amp; LAW<br />{Ms. GOWTHAMI B N}<br />[Classroom - A420]</td>
      </tr>
      <tr>
        <td>01:30 PM to 02:45 PM</td>
        <td colspan="5">Lunch Break</td>
      </tr>
      <tr>
        <td>02:45 PM to 03:35 PM</td>
        <td></td>
        <td>MENTOR-HR</td>
        <td rowspan="2">26EN1102 - ENGINEERING CHEMISTRY FOR CS CLUSTER (Lab)<br />{Dr. NINGARAJU.C<br />Dr. DIPEN BISWAKARMA}<br />[Laboratory - A118]</td>
        <td></td>
        <td></td>
      </tr>
      <tr>
        <td>03:35 PM to 04:25 PM</td>
        <td>26EN1110 - DESIGN STUDIO I: ENGINEERING PROBLEM SOLVING<br />{Dr. SATHYAMOORTHY B}<br />[Classroom - A420]</td>
        <td></td>
        <td></td>
        <td></td>
      </tr>
    </tbody>
  </table>
</form>
</body></html>
`;

const HOLIDAY_FRIDAY_TIMETABLE_HTML = `
<html><body>
<form method="post" action="./TTM_TimeTable_StudentTimeTable.aspx">
  <input type="hidden" value="VS_HOLIDAY" id="__VIEWSTATE" name="__VIEWSTATE" />
  <input type="hidden" name="__VIEWSTATEGENERATOR" id="__VIEWSTATEGENERATOR" value="C2EE9ABB" />
  <input type="hidden" value="EV_HOLIDAY" name="__EVENTVALIDATION" id="__EVENTVALIDATION" />
  <table id="sample_1">
    <thead>
      <tr><th>Time</th><th>Monday</th><th>Tuesday</th><th>Wednesday</th><th>Thursday</th><th>Friday</th><th>Saturday</th></tr>
    </thead>
    <tbody>
      <tr>
        <td>08:30 AM to 09:30 AM</td>
        <td>26EN1101 - LINEAR ALGEBRA AND DATA FOUNDATIONS<br />{Dr. ANUP KUMAR BEHERA}</td>
        <td></td>
        <td></td>
        <td></td>
        <td rowspan="9">Holiday Kanakadasa Jayanthi</td>
        <td></td>
      </tr>
      <tr><td>09:30 AM to 10:30 AM</td><td></td><td></td><td></td><td></td><td></td></tr>
      <tr><td>10:30 AM to 11:00 AM</td><td colspan="4">Short Break</td><td></td></tr>
      <tr><td>11:00 AM to 11:50 AM</td><td></td><td></td><td></td><td></td><td></td></tr>
      <tr><td>11:50 AM to 12:40 PM</td><td></td><td></td><td></td><td></td><td></td></tr>
      <tr><td>12:40 PM to 01:30 PM</td><td></td><td></td><td></td><td></td><td></td></tr>
      <tr><td>01:30 PM to 02:45 PM</td><td colspan="4">Lunch Break</td><td></td></tr>
      <tr><td>02:45 PM to 03:35 PM</td><td></td><td></td><td></td><td></td><td></td></tr>
      <tr><td>03:35 PM to 04:25 PM</td><td></td><td></td><td></td><td></td><td></td></tr>
    </tbody>
  </table>
</form>
</body></html>
`;

function createMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
      return this;
    },
    getHeader(k) {
      return this.headers[k.toLowerCase()];
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.body = data;
      return this;
    },
    end(data) {
      if (data && typeof data === 'string') {
        try { this.body = JSON.parse(data); } catch { this.body = data; }
      }
      return this;
    }
  };
}

describe('Tier 5: R2 ERP Login, Cookies, & Cloud Timeout Classification', () => {
  test('R2-01: classifyNetworkError maps UND_ERR_CONNECT_TIMEOUT and ETIMEDOUT to 504 ERP_TIMEOUT', () => {
    const err1 = new TypeError('fetch failed');
    err1.cause = { code: 'UND_ERR_CONNECT_TIMEOUT' };
    const c1 = classifyNetworkError(err1);
    expect(c1.statusCode).toBe(504);
    expect(c1.errorCode).toBe('ERP_TIMEOUT');

    const err2 = new Error('connect ETIMEDOUT');
    err2.code = 'ETIMEDOUT';
    const c2 = classifyNetworkError(err2);
    expect(c2.statusCode).toBe(504);
    expect(c2.errorCode).toBe('ERP_TIMEOUT');

    const err3 = new DOMException('Timed out', 'TimeoutError');
    const c3 = classifyNetworkError(err3);
    expect(c3.statusCode).toBe(504);
    expect(c3.errorCode).toBe('ERP_TIMEOUT');
  });

  test('R2-02: classifyNetworkError maps ECONNREFUSED, ECONNRESET, ENOTFOUND to 502 ERP_UNREACHABLE', () => {
    for (const code of ['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_SOCKET']) {
      const err = new TypeError('fetch failed');
      err.cause = { code };
      const c = classifyNetworkError(err);
      expect(c.statusCode).toBe(502);
      expect(c.errorCode).toBe('ERP_UNREACHABLE');
    }
  });

  test('R2-03: mergeCookieMaps preserves __Host-AntiXsrfToken from GET and overwrites NCBL from POST', () => {
    const getRes = {
      headers: {
        getSetCookie: () => [
          '__Host-AntiXsrfToken=xsrf123; path=/; secure; HttpOnly; SameSite=None',
        ],
      },
    };
    const postRes = {
      headers: {
        getSetCookie: () => [
          'ASP.NET_SessionId=sess456; path=/; HttpOnly',
          'NCBL=ncbl_first; path=/',
          'NCBL=ncbl_final; path=/',
        ],
      },
    };
    const merged = mergeCookieMaps(parseCookies(getRes), parseCookies(postRes));
    expect(merged.sessionId).toBe('sess456');
    expect(merged.ncbl).toBe('ncbl_final');
    expect(merged.cookieHeader).toContain('__Host-AntiXsrfToken=xsrf123');
    expect(merged.cookieHeader).toContain('ASP.NET_SessionId=sess456');
    expect(merged.cookieHeader).toContain('NCBL=ncbl_final');
  });

  test('R2-04: authenticateDsuErp accepts 302 /ChangePassword.aspx and sends GET __Host-AntiXsrfToken cookie on POST', async () => {
    let seenPostCookie = '';
    const srv = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url.includes('/Login.aspx')) {
        res.writeHead(200, {
          'Content-Type': 'text/html',
          'Set-Cookie': ['__Host-AntiXsrfToken=token_abc; path=/; HttpOnly'],
        });
        res.end('<input type="hidden" name="__VIEWSTATE" value="VS1" /><input type="hidden" name="__EVENTVALIDATION" value="EV1" />');
        return;
      }
      if (req.method === 'POST' && req.url.includes('/Login.aspx')) {
        seenPostCookie = req.headers.cookie || '';
        res.writeHead(302, {
          Location: '/ChangePassword.aspx',
          'Set-Cookie': [
            'ASP.NET_SessionId=live_sess_99; path=/; HttpOnly',
            'NCBL=live_ncbl_88; path=/; HttpOnly',
          ],
        });
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;
    try {
      const auth = await authenticateDsuErp('26UGENG2233', 'secret', { baseUrl: `http://127.0.0.1:${port}` });
      expect(auth.success).toBe(true);
      expect(auth.location).toBe('/ChangePassword.aspx');
      expect(seenPostCookie).toContain('__Host-AntiXsrfToken=token_abc');
      expect(auth.cookieHeader).toContain('__Host-AntiXsrfToken=token_abc');
      expect(auth.cookieHeader).toContain('ASP.NET_SessionId=live_sess_99');
      expect(auth.cookieHeader).toContain('NCBL=live_ncbl_88');
    } finally {
      await new Promise((r) => srv.close(r));
    }
  });

  test('R2-05: handler returns 502/504 JSON (never fake 200 profile) when attendance fetch fails or upstream drops', async () => {
    const srv = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url.includes('/Login.aspx')) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<input type="hidden" name="__VIEWSTATE" value="VS1" /><input type="hidden" name="__EVENTVALIDATION" value="EV1" />');
        return;
      }
      if (req.method === 'POST' && req.url.includes('/Login.aspx')) {
        res.writeHead(302, {
          Location: '/ChangePassword.aspx',
          'Set-Cookie': ['ASP.NET_SessionId=sess_ok; path=/'],
        });
        res.end();
        return;
      }
      if (req.url.includes('TTM_Attendance_StudentAttendance.aspx')) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Internal ERP Error');
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const prevBase = process.env.DSU_ERP_BASE_URL;
    process.env.DSU_ERP_BASE_URL = `http://127.0.0.1:${srv.address().port}`;
    try {
      const mockRes = createMockRes();
      await handler({ method: 'POST', body: { username: '26UGENG2233', password: 'pw' } }, mockRes);
      expect(mockRes.statusCode).toBe(502);
      expect(mockRes.body.success).toBe(false);
      expect(mockRes.body.errorCode).toBe('ERP_UNREACHABLE');
      expect(mockRes.body.isOfflineGateway).toBeUndefined();
    } finally {
      if (prevBase === undefined) delete process.env.DSU_ERP_BASE_URL;
      else process.env.DSU_ERP_BASE_URL = prevBase;
      await new Promise((r) => srv.close(r));
    }
  });

  test('R2-06: handler delegates cleanly via DSU_ERP_PROXY_URL and classifies non-JSON proxy errors', async () => {
    let seenToken = '';
    const srv = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/api/erp/attendance') {
        seenToken = req.headers['x-proxy-token'] || '';
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (body.password === 'bad_proxy') {
            res.writeHead(502, { 'Content-Type': 'text/html' });
            res.end('<html>Bad Gateway</html>');
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            success: true,
            studentName: 'PROXY STUDENT',
            usn: body.username,
            overall: { conducted: 10, attended: 9, absent: 1, percentage: 90 },
            subjects: [],
            timetable: { totalWeeklyClasses: 21 },
          }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const prevProxyUrl = process.env.DSU_ERP_PROXY_URL;
    const prevUseProxy = process.env.DSU_USE_PROXY;
    const prevToken = process.env.DSU_ERP_PROXY_TOKEN;
    process.env.DSU_ERP_PROXY_URL = `http://127.0.0.1:${srv.address().port}`;
    process.env.DSU_USE_PROXY = 'true';
    process.env.DSU_ERP_PROXY_TOKEN = 'secret-tok';
    try {
      const okRes = createMockRes();
      await handler({ method: 'POST', body: { username: ' 26UGENG2233 ', password: 'valid' } }, okRes);
      expect(okRes.statusCode).toBe(200);
      expect(okRes.body.success).toBe(true);
      expect(okRes.body.studentName).toBe('PROXY STUDENT');
      expect(seenToken).toBe('secret-tok');

      const badRes = createMockRes();
      await handler({ method: 'POST', body: { username: '26UGENG2233', password: 'bad_proxy' } }, badRes);
      expect(badRes.statusCode).toBe(502);
      expect(badRes.body.success).toBe(false);
      expect(badRes.body.errorCode).toBe('ERP_PROXY_ERROR');
    } finally {
      if (prevProxyUrl === undefined) delete process.env.DSU_ERP_PROXY_URL;
      else process.env.DSU_ERP_PROXY_URL = prevProxyUrl;
      if (prevUseProxy === undefined) delete process.env.DSU_USE_PROXY;
      else process.env.DSU_USE_PROXY = prevUseProxy;
      if (prevToken === undefined) delete process.env.DSU_ERP_PROXY_TOKEN;
      else process.env.DSU_ERP_PROXY_TOKEN = prevToken;
      await new Promise((r) => srv.close(r));
    }
  });
});

describe('Tier 5: R3 Timetable Parsing & Attendance Calculations', () => {
  test('R3-01: parseTimeTableHtml handles rowspan=2 blocks, combined time spans, multiline faculty, and 21 totalWeeklyClasses', () => {
    const parsed = parseTimeTableHtml(SAMPLE_TIMETABLE_HTML, { startDate: '2026-11-29' });
    expect(parsed).toBeTruthy();
    expect(parsed.totalWeeklyClasses).toBe(21);
    expect(parsed.weeklyHoursByDay).toEqual({
      Monday: 4,
      Tuesday: 5,
      Wednesday: 5,
      Thursday: 3,
      Friday: 4,
      Saturday: 0,
    });

    const tueLab = parsed.scheduleByDay.Tuesday.find((s) => s.code === '26EN1105');
    expect(tueLab).toBeDefined();
    expect(tueLab.time).toBe('08:30 AM to 10:30 AM');
    expect(tueLab.hours).toBe(2);
    expect(tueLab.slotType).toBe('Practical');
    expect(tueLab.faculty).toContain('Mr. KARTHIK S B');
    expect(tueLab.faculty).toContain('Dr. SHASHWATH PATIL');

    const tueCBlock = parsed.scheduleByDay.Tuesday.find((s) => s.code === '26EN1107');
    expect(tueCBlock).toBeDefined();
    expect(tueCBlock.time).toBe('11:00 AM to 12:40 PM');
    expect(tueCBlock.hours).toBe(2);
    expect(tueCBlock.slotType).toBe('Practical');
    expect(tueCBlock.faculty).toBe('Mr. MAHENDRA, Ms. MEGHA H N');

    const monDesign = parsed.scheduleByDay.Monday.find((s) => s.code === '26EN1110');
    expect(monDesign.faculty).toBe('Dr. SATHYAMOORTHY B, Dr. MUKTI CHATURVEDI');

    expect(parsed.approxRemainingClasses).toBe(63);
  });

  test('R3-02: fetchTimeTableHtml skips postback when only Saturday has Holiday 1st Saturday, and posts back when Mon-Fri has Holiday', async () => {
    let postCount1 = 0;
    const srv1 = http.createServer((req, res) => {
      if (req.method === 'POST') postCount1++;
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(SAMPLE_TIMETABLE_HTML);
    });
    await new Promise((r) => srv1.listen(0, '127.0.0.1', r));
    try {
      const html1 = await fetchTimeTableHtml('__Host-AntiXsrfToken=x; ASP.NET_SessionId=s', {
        baseUrl: `http://127.0.0.1:${srv1.address().port}`,
      });
      expect(postCount1).toBe(0);
      expect(html1).toContain('26EN1112');
    } finally {
      await new Promise((r) => srv1.close(r));
    }

    let postCookies = '';
    const srv2 = http.createServer((req, res) => {
      if (req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(HOLIDAY_FRIDAY_TIMETABLE_HTML);
        return;
      }
      if (req.method === 'POST') {
        postCookies = req.headers.cookie || '';
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(SAMPLE_TIMETABLE_HTML);
        return;
      }
    });
    await new Promise((r) => srv2.listen(0, '127.0.0.1', r));
    try {
      const html2 = await fetchTimeTableHtml('__Host-AntiXsrfToken=x; ASP.NET_SessionId=s', {
        baseUrl: `http://127.0.0.1:${srv2.address().port}`,
        referenceDate: new Date('2026-11-27'),
      });
      expect(postCookies).toContain('__Host-AntiXsrfToken=x');
      expect(html2).toContain('26EN1112');
      const parsed2 = parseTimeTableHtml(html2, { startDate: '2026-11-29' });
      expect(parsed2.totalWeeklyClasses).toBe(21);
    } finally {
      await new Promise((r) => srv2.close(r));
    }
  });

  test('R3-03: parseAttendanceHtml preserves exact 0.00% without treating 0 as falsy', () => {
    const html = `
      <span id="ctl00_lblCurrentUsername">TEST STUDENT</span>
      <table id="tblAttendance">
        <tbody>
          <tr><td>1</td><td>Theory</td><td>26EN1101 - LINEAR ALGEBRA</td><td>5</td><td>0</td><td>5</td><td>0.00 %</td></tr>
        </tbody>
        <tfoot>
          <tr><td colspan="3">Total</td><td>5</td><td>0</td><td>5</td><td>0.00 %</td></tr>
        </tfoot>
      </table>
    `;
    const parsed = parseAttendanceHtml(html, '26UGENG9999');
    expect(parsed.overall.percentage).toBe(0);
    expect(parsed.subjects[0].percentage).toBe(0);
  });

  test('R3-04: computeRemainingClasses supports weekday string keys, excludes Activity, and sums multi-hour blocks', () => {
    const parsed = parseTimeTableHtml(SAMPLE_TIMETABLE_HTML, { startDate: '2026-11-29' });
    const count = computeRemainingClasses({
      timetableByDay: parsed.scheduleByDay,
      holidays: [{ date: '2026-11-27' }],
      saturdayRule: 'OFF_2ND_4TH',
      semesterEndDate: '2026-12-19',
      startDate: '2026-11-29',
    });
    expect(count).toBe(63);
  });

  test('R3-05: matchTimetableHoursForSubject bridges 26UGENG2233 attendance vs timetable codes and sums 21 hrs/wk', () => {
    const parsed = parseTimeTableHtml(SAMPLE_TIMETABLE_HTML, { startDate: '2026-11-29' });
    const subjects = [
      { code: '26EN1101', baseName: 'LINEAR ALGEBRA AND DATA FOUNDATIONS', slotType: 'Theory' },
      { code: '26EN1114', baseName: 'ENGINEERING CHEMISTRY FOR CS CLUSTER', slotType: 'Practical' },
      { code: '26EN1114', baseName: 'ENGINEERING CHEMISTRY FOR CS CLUSTER', slotType: 'Theory' },
      { code: '26EN1118', baseName: 'ENGINEERING GRAPHICS & GENERATIVE DESIGN FOR CS CLUSTER', slotType: 'Practical' },
      { code: '26EN1118', baseName: 'ENGINEERING GRAPHICS & GENERATIVE DESIGN FOR CS CLUSTER', slotType: 'Theory' },
      { code: '26EN1122', baseName: 'ENGINEERING SCIENCE COURSE II FOR CS - INTRODUCTION TO C PROGRAMMING', slotType: 'Practical' },
      { code: '26EN1122', baseName: 'ENGINEERING SCIENCE COURSE II FOR CS - INTRODUCTION TO C PROGRAMMING', slotType: 'Theory' },
      { code: '26EN1124', baseName: 'DESIGN STUDIO I: ENGINEERING PROBLEM SOLVING', slotType: 'Theory' },
      { code: '26EN1125', baseName: 'ENVIRONMENTAL SCIENCE', slotType: 'Theory' },
      { code: '26EN1126', baseName: 'INDIAN CONSTITUTION & LAW', slotType: 'Theory' },
    ];

    const matchedHours = subjects.map((s) => matchTimetableHoursForSubject(s, parsed).weeklyHours);
    expect(matchedHours).toEqual([3, 2, 2, 2, 2, 2, 2, 3, 2, 1]);
    expect(matchedHours.reduce((a, b) => a + b, 0)).toBe(21);
    expect(normalizeCourseTitle('INDIAN CONSTITUTION & LAW (Lecture)')).toBe('INDIAN CONSTITUTION AND LAW');
  });

  test('R3-06: calculateOverallAttendance tracks No Attendance (NA) and totalSlots without altering percentage', () => {
    const res = calculateOverallAttendance([
      { attended: 100, conducted: 109, noAttendance: 4 },
      { attended: 73, conducted: 80, noAttendance: 3 },
    ]);
    expect(res.totalAttended).toBe(173);
    expect(res.totalConducted).toBe(189);
    expect(res.totalNoAttendance).toBe(7);
    expect(res.totalSlots).toBe(196);
    expect(res.percentage).toBe(91.53);
  });

  test('R3-07: parseAttendanceHtml parses optional No Attendance column while excluding NA from percentage', () => {
    const html = `
      <span id="ctl00_lblCurrentUsername">TEST STUDENT</span>
      <table id="tblAttendance">
        <thead>
          <tr><th>Sr.</th><th>Slot Type</th><th>Course</th><th>Conducted</th><th>Present</th><th>Absent</th><th>No Attendance</th><th>Attendance %</th></tr>
        </thead>
        <tbody>
          <tr><td>1</td><td>Theory</td><td>26EN1101 - LINEAR ALGEBRA</td><td>189</td><td>173</td><td>16</td><td>7</td><td>91.53 %</td></tr>
        </tbody>
        <tfoot>
          <tr><td colspan="3">Total</td><td>189</td><td>173</td><td>16</td><td>7</td><td>91.53 %</td></tr>
        </tfoot>
      </table>
    `;
    const parsed = parseAttendanceHtml(html, '26UGENG2233');
    expect(parsed.subjects[0].noAttendance).toBe(7);
    expect(parsed.overall.conducted).toBe(189);
    expect(parsed.overall.attended).toBe(173);
    expect(parsed.overall.noAttendance).toBe(7);
    expect(parsed.overall.totalSlots).toBe(196);
    expect(parsed.overall.percentage).toBe(91.53);
  });
});

describe('Tier 5: R4 Client Storage & Error Propagation', () => {
  test('R4-01: fetchAttendance propagates 504/502 errors without fabricating offline profile or writing storage', async () => {
    const storeMap = new Map();
    const mockStorage = {
      getItem: (k) => storeMap.get(k) ?? null,
      setItem: (k, v) => storeMap.set(k, v),
      removeItem: (k) => storeMap.delete(k),
    };
    globalThis.localStorage = mockStorage;
    globalThis.sessionStorage = mockStorage;

    const srv = http.createServer((req, res) => {
      if (req.url === '/api/erp/attendance') {
        res.writeHead(504, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: false,
          errorCode: 'ERP_TIMEOUT',
          error: 'DSU ERP server (ums.mydsi.org) timed out.',
        }));
      }
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const result = await fetchAttendance(
        { username: '26UGENG2233', password: 'pw' },
        { baseUrl: `http://127.0.0.1:${srv.address().port}` }
      );
      expect(result.success).toBe(false);
      expect(result.status).toBe(504);
      expect(result.errorCode).toBe('ERP_TIMEOUT');
      expect(result.isOfflineGateway).toBeUndefined();
      expect(storeMap.has(CACHE_KEY)).toBe(false);
    } finally {
      await new Promise((r) => srv.close(r));
    }
  });

  test('R4-02: clearAttendanceCache removes cache key from both localStorage and sessionStorage', () => {
    const lsMap = new Map([[CACHE_KEY, '{"data":true}']]);
    const ssMap = new Map([[CACHE_KEY, '{"data":true}']]);
    globalThis.localStorage = {
      removeItem: (k) => lsMap.delete(k),
    };
    globalThis.sessionStorage = {
      removeItem: (k) => ssMap.delete(k),
    };
    clearAttendanceCache();
    expect(lsMap.has(CACHE_KEY)).toBe(false);
    expect(ssMap.has(CACHE_KEY)).toBe(false);
  });
});
