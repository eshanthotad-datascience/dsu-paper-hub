/**
 * src/lib/attendanceCalculations.js
 * Authoritative Pure Mathematical Calculation Engine for DSU Paper Hub
 * Matches PROJECT.md M3 specification and provides zero-dependency calculation formulas.
 */

/**
 * Calculates standard percentage.
 * @param {number} attended 
 * @param {number} conducted 
 * @returns {number} percentage rounded to 2 decimal places
 */
export function calculatePercentage(attended, conducted) {
  const rawC = Number(conducted);
  const rawA = Number(attended);
  const c = Number.isFinite(rawC) ? rawC : 0;
  const a = Number.isFinite(rawA) ? rawA : 0;
  if (c <= 0) return 100.0;
  if (a >= c) return 100.0;
  if (a <= 0) return 0.0;
  const pct = (a / c) * 100;
  return Math.min(100.0, Math.max(0.0, Math.round(pct * 100) / 100));
}

function finiteNonNeg(val) {
  const num = Number(val);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

function normalizeTargetPct(targetPct) {
  if (
    targetPct === null ||
    targetPct === undefined ||
    (typeof targetPct === 'string' && targetPct.trim() === '')
  ) {
    return 75;
  }
  const num = Number(targetPct);
  if (!Number.isFinite(num)) return 75;
  return Math.min(100, Math.max(0, num));
}

/**
 * Calculates overall attendance across an array of subjects.
 * Modes: 'weighted' (default, contact-hour based) or 'unweighted' (mean of percentages).
 */
export function calculateOverallAttendance(subjects = [], mode = 'weighted') {
  const validSubjects = Array.isArray(subjects)
    ? subjects.filter(s => s && typeof s === 'object')
    : [];

  if (validSubjects.length === 0) {
    return {
      percentage: 100.0,
      totalAttended: 0,
      totalConducted: 0,
      totalNoAttendance: 0,
      totalPending: 0,
      totalSlots: 0,
    };
  }

  let totalAttended = 0;
  let totalConducted = 0;
  let totalNoAttendance = 0;
  let totalPending = 0;

  for (const s of validSubjects) {
    const att = finiteNonNeg(s.attended);
    const cond = Math.max(att, finiteNonNeg(s.conducted ?? s.total));
    totalAttended += att;
    totalConducted += cond;
    totalNoAttendance += finiteNonNeg(s.noAttendance);
    totalPending += finiteNonNeg(s.pending);
  }
  const totalSlots = totalConducted + totalNoAttendance + totalPending;

  if (mode === 'unweighted') {
    const valid = validSubjects
      .map(s => {
        const att = finiteNonNeg(s.attended);
        const cond = Math.max(att, finiteNonNeg(s.conducted ?? s.total));
        return { att, cond };
      })
      .filter(s => s.cond > 0);
    const mean = valid.length > 0
      ? valid.reduce((sum, s) => sum + calculatePercentage(s.att, s.cond), 0) / valid.length
      : 100.0;
    return {
      percentage: Math.round(mean * 100) / 100,
      totalAttended,
      totalConducted,
      totalNoAttendance,
      totalPending,
      totalSlots,
    };
  }

  return {
    percentage: calculatePercentage(totalAttended, totalConducted),
    totalAttended,
    totalConducted,
    totalNoAttendance,
    totalPending,
    totalSlots,
  };
}

export function calculateAggregateAttendance(subjects) {
  return calculateOverallAttendance(subjects, 'weighted');
}

/**
 * Static immediate streak advice (when future semester schedule length is unknown).
 * Computes:
 * - canSkip (y_skip = floor((100*A - T*C) / T)) when current >= T
 * - classesNeeded (x_needed = ceil((T*C - 100*A) / (100 - T))) when current < T
 */
export function calculateStaticAdvice(attended, conducted, targetPct = 75) {
  const A = finiteNonNeg(attended);
  const C = Math.max(A, finiteNonNeg(conducted));
  const T = normalizeTargetPct(targetPct);
  const pct = calculatePercentage(A, C);

  if (C === 0) {
    return {
      pct: 100.0,
      status: 'safe',
      canSkip: 0,
      classesNeeded: 0,
      mustAttend: 0,
      adviceText: 'No classes conducted yet.'
    };
  }

  if (T <= 0) {
    return {
      pct,
      status: 'safe',
      canSkip: C,
      classesNeeded: 0,
      mustAttend: 0,
      adviceText: 'On track! No minimum attendance target required.'
    };
  }

  const meetsTarget = T < 100 ? 100 * A >= T * C : (T === 100 && A >= C);

  if (meetsTarget) {
    let canSkip = Math.max(0, Math.floor((100 * A - T * C) / T + 1e-9));
    for (let i = 0; i < 100 && canSkip > 0 && 100 * A < T * (C + canSkip); i++) {
      canSkip -= 1;
    }
    if (canSkip > 0) {
      return {
        pct,
        status: 'safe',
        canSkip,
        classesNeeded: 0,
        mustAttend: 0,
        adviceText: `On track! You can skip ${canSkip} upcoming class${canSkip === 1 ? '' : 'es'}.`
      };
    } else {
      return {
        pct,
        status: 'tight',
        canSkip: 0,
        classesNeeded: 0,
        mustAttend: 0,
        adviceText: 'Attendance is tight. Attend your next class to stay above target.'
      };
    }
  } else {
    if (T >= 100) {
      return {
        pct,
        status: 'danger',
        canSkip: 0,
        classesNeeded: Infinity,
        mustAttend: Infinity,
        adviceText: 'Cannot achieve 100% attendance once a class has been missed.'
      };
    }
    let classesNeeded = Math.max(1, Math.ceil((T * C - 100 * A) / (100 - T) - 1e-9));
    for (let i = 0; i < 100 && classesNeeded > 1 && 100 * (A + classesNeeded - 1) >= T * (C + classesNeeded - 1); i++) {
      classesNeeded -= 1;
    }
    for (let i = 0; i < 100 && 100 * (A + classesNeeded) < T * (C + classesNeeded); i++) {
      classesNeeded += 1;
    }
    return {
      pct,
      status: 'danger',
      canSkip: 0,
      classesNeeded,
      mustAttend: classesNeeded,
      adviceText: `Need to attend next ${classesNeeded} consecutive class${classesNeeded === 1 ? '' : 'es'} to hit ${T}%.`
    };
  }
}

export function calculateStreakProjection(attended, conducted, targetPct = 75) {
  const adv = calculateStaticAdvice(attended, conducted, targetPct);
  return {
    canSkip: adv.canSkip,
    mustAttend: adv.classesNeeded,
    classesNeeded: adv.classesNeeded,
    status: adv.status,
    pct: adv.pct
  };
}

/**
 * Calendar-Aware Projection Engine.
 * Evaluates full semester trajectory incorporating future scheduled classes F.
 */
export function calculateCalendarProjection({
  attended,
  conducted,
  futureSlots = 0,
  targetPct = 75
}) {
  const A = finiteNonNeg(attended);
  const C = Math.max(A, finiteNonNeg(conducted));
  const F = finiteNonNeg(futureSlots);
  const T = normalizeTargetPct(targetPct);
  const currentPct = calculatePercentage(A, C);

  const meetsCurrentTarget = T <= 0
    ? true
    : (C === 0 ? T <= 100 : (T < 100 ? 100 * A >= T * C : (T === 100 && A >= C)));

  // When no future classes remain
  if (F === 0) {
    if (!meetsCurrentTarget) {
      const deficit = Math.max(0, Math.ceil((C * T) / 100 - 1e-9) - A);
      return {
        pct: currentPct,
        status: 'cooked',
        isReachable: false,
        isCooked: true,
        maxPossiblePct: currentPct,
        maxAttainablePct: currentPct,
        futureSlots: 0,
        deficit,
        classesNeeded: 0,
        mustAttend: 0,
        neededClasses: 0,
        requiredFutureAttendance: 0,
        canSkip: 0,
        allowedFutureAbsences: 0,
        adviceText: `You're cooked — semester ended with 0 classes remaining. Final attendance is ${currentPct}% (target ${T}% missed).`
      };
    } else {
      return {
        pct: currentPct,
        status: 'safe',
        isReachable: true,
        isCooked: false,
        maxPossiblePct: currentPct,
        maxAttainablePct: currentPct,
        futureSlots: 0,
        deficit: 0,
        classesNeeded: 0,
        mustAttend: 0,
        neededClasses: 0,
        requiredFutureAttendance: 0,
        canSkip: 0,
        allowedFutureAbsences: 0,
        adviceText: `Target achieved! Final attendance is ${currentPct}%. Semester complete with no remaining classes.`
      };
    }
  }

  const finalConducted = C + F;
  const maxPossibleAttended = A + F;
  const maxPossiblePct = calculatePercentage(maxPossibleAttended, finalConducted);

  if (T <= 0) {
    return {
      pct: currentPct,
      status: 'safe',
      isReachable: true,
      isCooked: false,
      maxPossiblePct,
      maxAttainablePct: maxPossiblePct,
      futureSlots: F,
      deficit: 0,
      classesNeeded: 0,
      mustAttend: 0,
      neededClasses: 0,
      requiredFutureAttendance: 0,
      canSkip: F,
      allowedFutureAbsences: F,
      adviceText: `Can skip ${F} of ${F} remaining classes — no minimum attendance target required.`
    };
  }

  const reqAttended = Math.ceil((finalConducted * T) / 100.0 - 1e-9);

  // Feasibility Check
  if (maxPossibleAttended < reqAttended) {
    const deficit = reqAttended - maxPossibleAttended;
    const needed = reqAttended - A;
    return {
      pct: currentPct,
      status: 'cooked',
      isReachable: false,
      isCooked: true,
      maxPossiblePct,
      maxAttainablePct: maxPossiblePct,
      futureSlots: F,
      deficit,
      classesNeeded: needed,
      mustAttend: needed,
      neededClasses: needed,
      requiredFutureAttendance: needed,
      canSkip: 0,
      allowedFutureAbsences: 0,
      adviceText: `You're cooked — need ${needed}, but only ${F} classes left! Max achievable is ${maxPossiblePct}%.`
    };
  }

  // Reachable target
  const needed = Math.max(0, reqAttended - A);
  const canSkip = Math.max(0, F - needed);

  if (meetsCurrentTarget) {
    return {
      pct: currentPct,
      status: canSkip > 0 ? 'safe' : 'tight',
      isReachable: true,
      isCooked: false,
      maxPossiblePct,
      maxAttainablePct: maxPossiblePct,
      futureSlots: F,
      deficit: 0,
      classesNeeded: needed,
      mustAttend: needed,
      neededClasses: needed,
      requiredFutureAttendance: needed,
      canSkip,
      allowedFutureAbsences: canSkip,
      adviceText: canSkip > 0
        ? `Can skip ${canSkip} of ${F} remaining classes to finish at ${T}%.`
        : `Attendance is tight. Must attend ${needed} of ${F} remaining classes.`
    };
  } else {
    return {
      pct: currentPct,
      status: 'warning',
      isReachable: true,
      isCooked: false,
      maxPossiblePct,
      maxAttainablePct: maxPossiblePct,
      futureSlots: F,
      deficit: 0,
      classesNeeded: needed,
      mustAttend: needed,
      neededClasses: needed,
      requiredFutureAttendance: needed,
      canSkip,
      allowedFutureAbsences: canSkip,
      adviceText: `Need ${needed} of ${F} remaining classes to reach ${T}%.`
    };
  }
}

/**
 * Timezone-safe local date parser.
 * Prevents UTC midnight strings ('YYYY-MM-DD') from shifting backward in negative UTC offsets.
 */
export function parseLocalDate(input) {
  if (!input) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return today;
  }
  if (input instanceof Date) {
    const d = new Date(input.getTime());
    if (Number.isNaN(d.getTime())) {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      return today;
    }
    d.setHours(0, 0, 0, 0);
    return d;
  }
  if (typeof input === 'string') {
    const match = input.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:T.*)?$/);
    if (match) {
      const year = parseInt(match[1], 10);
      const month = parseInt(match[2], 10) - 1;
      const day = parseInt(match[3], 10);
      return new Date(year, month, day, 0, 0, 0, 0);
    }
  }
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return today;
  }
  d.setHours(0, 0, 0, 0);
  return d;
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/**
 * Normalizes a course title for resilient matching across ERP Attendance and TimeTable tables.
 */
export function normalizeCourseTitle(title) {
  if (!title || typeof title !== 'string') return '';
  return title
    .toUpperCase()
    .replace(/\((?:THEORY|PRACTICAL|LAB|LABORATORY|LECTURE|TUTORIAL)\)/g, ' ')
    .replace(/&/g, ' AND ')
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const LEVEL_TOKENS = new Set([
  'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X',
  '1', '2', '3', '4', '5', '6', '7', '8', '9', '10'
]);

function courseTitlesMatch(titleA, titleB) {
  const a = normalizeCourseTitle(titleA);
  const b = normalizeCourseTitle(titleB);
  if (!a || !b) return false;
  if (a === b) return true;

  const tokensA = new Set(a.split(' ').filter(Boolean));
  const tokensB = new Set(b.split(' ').filter(Boolean));

  // Prevent distinct Roman numerals (I vs II) or course level numbers (1 vs 2) from matching
  const levelsA = [...tokensA].filter((t) => LEVEL_TOKENS.has(t));
  const levelsB = [...tokensB].filter((t) => LEVEL_TOKENS.has(t));
  if (levelsA.length !== levelsB.length || levelsA.some((t) => !tokensB.has(t))) {
    return false;
  }

  // Handle minor suffix differences like "INTRODUCTION TO C" vs "INTRODUCTION TO C PROGRAMMING"
  if (a.length >= 8 && b.length >= 8 && (a === b || a.startsWith(b + ' ') || b.startsWith(a + ' '))) {
    return true;
  }

  const minSize = Math.min(tokensA.size, tokensB.size);
  if (minSize < 2) return false;

  let overlap = 0;
  for (const tok of tokensA) {
    if (tokensB.has(tok)) overlap++;
  }
  return overlap / minSize >= 0.85 && overlap / Math.max(tokensA.size, tokensB.size) >= 0.75;
}

/**
 * Matches a subject from #tblAttendance against parsed #sample_1 timetable slots,
 * bridging course-code differences between Attendance and TimeTable tables and separating Theory/Practical.
 */
export function matchTimetableHoursForSubject(subject, timetable) {
  const empty = { weeklyHours: 0, matchedSlotsByDay: {}, matchedBy: 'none' };
  if (!subject || !timetable) return empty;

  const subCode = String(subject.code || '').trim().toUpperCase();
  const subTitle = subject.baseName || subject.name || '';
  const subSlotType = String(subject.slotType || '').trim().toLowerCase();
  const scheduleByDay = timetable.scheduleByDay;
  const hasAnySchedule = Boolean(
    scheduleByDay && typeof scheduleByDay === 'object' && Object.keys(scheduleByDay).length > 0
  );

  if (scheduleByDay && typeof scheduleByDay === 'object') {
    const codeMatchedByDay = {};
    const titleMatchedByDay = {};
    let hasCodeMatches = false;
    let hasTitleMatches = false;

    for (const [day, slots] of Object.entries(scheduleByDay)) {
      if (!Array.isArray(slots)) continue;
      for (const slot of slots) {
        if (!slot || String(slot.slotType || '').toLowerCase() === 'activity') continue;
        const slotCode = String(slot.code || '').trim().toUpperCase();
        if (subCode && slotCode && slotCode === subCode) {
          hasCodeMatches = true;
          if (!codeMatchedByDay[day]) codeMatchedByDay[day] = [];
          codeMatchedByDay[day].push(slot);
        } else if (subTitle && courseTitlesMatch(subTitle, slot.title || '')) {
          hasTitleMatches = true;
          if (!titleMatchedByDay[day]) titleMatchedByDay[day] = [];
          titleMatchedByDay[day].push(slot);
        }
      }
    }

    const courseMatchedByDay = hasCodeMatches ? codeMatchedByDay : (hasTitleMatches ? titleMatchedByDay : null);
    if (courseMatchedByDay) {
      const slotTypeFilteredByDay = {};
      let slotTypeHours = 0;
      let allCourseHours = 0;

      for (const [day, slots] of Object.entries(courseMatchedByDay)) {
        for (const slot of slots) {
          const rawHrs = Number(slot.hours);
          const hrs = Number.isFinite(rawHrs) && rawHrs > 0 ? rawHrs : 1;
          allCourseHours += hrs;
          if (!subSlotType || String(slot.slotType || 'Theory').toLowerCase() === subSlotType) {
            if (!slotTypeFilteredByDay[day]) slotTypeFilteredByDay[day] = [];
            slotTypeFilteredByDay[day].push(slot);
            slotTypeHours += hrs;
          }
        }
      }

      if (slotTypeHours > 0) {
        return {
          weeklyHours: slotTypeHours,
          matchedSlotsByDay: slotTypeFilteredByDay,
          matchedBy: hasCodeMatches ? 'code_and_slot' : 'title_and_slot',
        };
      }

      if (!subSlotType && allCourseHours > 0) {
        return {
          weeklyHours: allCourseHours,
          matchedSlotsByDay: courseMatchedByDay,
          matchedBy: hasCodeMatches ? 'code' : 'title',
        };
      }

      // Course matched in scheduleByDay but has 0 hours for the requested subSlotType:
      // do not fall through to weeklyHoursByCourse (prevents Theory hours bleeding into Practical).
      return empty;
    }
  }

  // Fallback to pre-aggregated maps if scheduleByDay wasn't provided or had no match
  if (subCode) {
    const slotKey = `${subCode}_${subSlotType}`;
    if (subSlotType && timetable.weeklyHoursBySlot?.[slotKey] > 0) {
      return {
        weeklyHours: timetable.weeklyHoursBySlot[slotKey],
        matchedSlotsByDay: {},
        matchedBy: 'slot_map',
      };
    }
    if (!hasAnySchedule && timetable.weeklyHoursByCourse?.[subCode] > 0) {
      return {
        weeklyHours: timetable.weeklyHoursByCourse[subCode],
        matchedSlotsByDay: {},
        matchedBy: 'course_map',
      };
    }
  }

  return empty;
}

/**
 * Computes remaining class instances between startDate (or today) and semesterEndDate.
 * Accepts numeric day keys (0..6) or weekday names ('Monday'..'Saturday'),
 * excludes Activity slots, and counts multi-hour blocks (slot.hours).
 */
export function computeRemainingClasses({
  timetableByDay = {},
  holidays = [],
  saturdayOffRule,
  saturdayRule,
  semesterEndDate,
  startDate
} = {}) {
  if (!semesterEndDate || !timetableByDay || typeof timetableByDay !== 'object') return 0;

  const effectiveSaturdayRule = saturdayOffRule || saturdayRule || 'OFF_2ND_4TH';

  const endDate = parseLocalDate(semesterEndDate);
  endDate.setHours(23, 59, 59, 999);

  const cur = parseLocalDate(startDate);

  if (cur > endDate) return 0;

  const safeHolidays = Array.isArray(holidays) ? holidays : [];
  const holidaySet = new Set(
    safeHolidays
      .filter(Boolean)
      .map(h => (typeof h === 'string' ? h : h?.date))
      .filter(d => typeof d === 'string')
      .map(d => d.trim())
      .filter(Boolean)
  );

  let futureCount = 0;
  const runnerDate = new Date(cur);

  while (runnerDate <= endDate) {
    const y = runnerDate.getFullYear();
    const m = String(runnerDate.getMonth() + 1).padStart(2, '0');
    const d = String(runnerDate.getDate()).padStart(2, '0');
    const dateStr = `${y}-${m}-${d}`;

    const dayOfWeek = runnerDate.getDay(); // 0 = Sun, 6 = Sat

    let isHoliday = holidaySet.has(dateStr);

    if (dayOfWeek === 0) {
      isHoliday = true; // Sunday off
    } else if (dayOfWeek === 6) {
      if (effectiveSaturdayRule === 'OFF_ALL') {
        isHoliday = true;
      } else if (effectiveSaturdayRule === 'OFF_2ND_4TH') {
        const dom = runnerDate.getDate();
        const satIdx = Math.ceil(dom / 7);
        if (satIdx === 2 || satIdx === 4) {
          isHoliday = true;
        }
      }
    }

    if (!isHoliday) {
      const dayClasses = timetableByDay[dayOfWeek] ?? timetableByDay[DAY_NAMES[dayOfWeek]];
      if (Array.isArray(dayClasses)) {
        for (const slot of dayClasses) {
          if (slot && typeof slot === 'object') {
            if (String(slot.slotType || '').toLowerCase() === 'activity') continue;
            const rawHrs = Number(slot.hours);
            futureCount += Number.isFinite(rawHrs) && rawHrs > 0 ? rawHrs : 1;
          } else if (typeof slot === 'number' && Number.isFinite(slot) && slot > 0) {
            futureCount += slot;
          } else if (typeof slot === 'string' && slot.trim()) {
            futureCount += 1;
          }
        }
      } else if (typeof dayClasses === 'number' && Number.isFinite(dayClasses) && dayClasses > 0) {
        futureCount += dayClasses;
      }
    }

    runnerDate.setDate(runnerDate.getDate() + 1);
  }

  return futureCount;
}

export default {
  calculatePercentage,
  calculateOverallAttendance,
  calculateAggregateAttendance,
  calculateStaticAdvice,
  calculateStreakProjection,
  calculateCalendarProjection,
  parseLocalDate,
  normalizeCourseTitle,
  matchTimetableHoursForSubject,
  computeRemainingClasses
};
