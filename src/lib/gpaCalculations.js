/**
 * src/lib/gpaCalculations.js
 *
 * Pure mathematical calculation engine for DSU SGPA/CGPA Calculator.
 * Zero external dependencies — handles blank/unscored rows cleanly so
 * new users start with an empty slate rather than pre-filled fake marks.
 */

import { DSU_GRADE_SCALE, EXCLUDED_GRADES, WEIGHTAGE_PRESETS } from "../data/gpaCurriculum.js";

export function clamp(value, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return min;
  return Math.min(max, Math.max(min, num));
}

export function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

export function isFilled(value) {
  return value !== null && value !== undefined && String(value).trim() !== "" && Number.isFinite(Number(value));
}

export function getActiveWeightage(presetId, customWeights) {
  if (presetId === "custom" && customWeights) {
    const mse = Math.max(0, Number(customWeights.mse) || 0);
    const internals = Math.max(0, Number(customWeights.internals) || 0);
    const see = Math.max(0, Number(customWeights.see) || 0);
    return { id: "custom", label: "Custom", mse, internals, see, sum: mse + internals + see };
  }
  const preset = WEIGHTAGE_PRESETS.find((p) => p.id === presetId) || WEIGHTAGE_PRESETS[0];
  return {
    id: preset.id,
    label: preset.label,
    mse: preset.mse,
    internals: preset.internals,
    see: preset.see,
    sum: preset.mse + preset.internals + preset.see,
  };
}

export function getNormalizedWeights(weightage) {
  const sum = (Number(weightage?.mse) || 0) + (Number(weightage?.internals) || 0) + (Number(weightage?.see) || 0);
  if (sum <= 0) {
    return { mse: 20, internals: 40, see: 40, rawSum: 0, isValid: false };
  }
  return {
    mse: ((Number(weightage.mse) || 0) / sum) * 100,
    internals: ((Number(weightage.internals) || 0) / sum) * 100,
    see: ((Number(weightage.see) || 0) / sum) * 100,
    rawSum: round2(sum),
    isValid: Math.abs(sum - 100) < 0.01,
  };
}

export function getGradeFromPercentage(pct) {
  const safePct = clamp(pct, 0, 100);
  for (const band of DSU_GRADE_SCALE) {
    if (safePct + 1e-9 >= band.min) {
      return band;
    }
  }
  return DSU_GRADE_SCALE[DSU_GRADE_SCALE.length - 1];
}

export function getGradeFromPoint(point) {
  const gp = clamp(point, 0, 10);
  if (gp >= 9.5) return DSU_GRADE_SCALE[0];
  if (gp >= 8.5) return DSU_GRADE_SCALE[1];
  if (gp >= 7.5) return DSU_GRADE_SCALE[2];
  if (gp >= 6.5) return DSU_GRADE_SCALE[3];
  if (gp >= 5.5) return DSU_GRADE_SCALE[4];
  if (gp >= 4.5) return DSU_GRADE_SCALE[5];
  if (gp >= 3.5) return DSU_GRADE_SCALE[6];
  return DSU_GRADE_SCALE[7];
}

export function getNextGradeBracket(currentGrade) {
  const idx = DSU_GRADE_SCALE.findIndex((g) => g.grade === currentGrade);
  if (idx <= 0) return null;
  return DSU_GRADE_SCALE[idx - 1];
}

export function computeComponentBreakdown(subject, weightage) {
  const norm = getNormalizedWeights(weightage);
  const mseMax = Math.max(1, Number(subject.mseMax) || 40);
  const internalsMax = Math.max(1, Number(subject.internalsMax) || 40);
  const seeMax = Math.max(1, Number(subject.seeMax) || 80);

  const hasAny = isFilled(subject.mse) || isFilled(subject.internals) || isFilled(subject.seePredicted);
  const mseVal = isFilled(subject.mse) ? clamp(subject.mse, 0, mseMax) : 0;
  const internalsVal = isFilled(subject.internals) ? clamp(subject.internals, 0, internalsMax) : 0;
  const seeVal = isFilled(subject.seePredicted) ? clamp(subject.seePredicted, 0, seeMax) : 0;

  const mseContrib = (mseVal / mseMax) * norm.mse;
  const internalsContrib = (internalsVal / internalsMax) * norm.internals;
  const seeContrib = (seeVal / seeMax) * norm.see;

  const fixedContrib = mseContrib + internalsContrib;
  const totalPct = clamp(fixedContrib + seeContrib, 0, 100);
  const maxPossiblePct = clamp(fixedContrib + norm.see, 0, 100);

  return {
    hasAny,
    mseVal,
    mseMax,
    mseContrib: round2(mseContrib),
    internalsVal,
    internalsMax,
    internalsContrib: round2(internalsContrib),
    seeVal,
    seeMax,
    seeContrib: round2(seeContrib),
    fixedContrib: round2(fixedContrib),
    totalPct: round2(totalPct),
    maxPossiblePct: round2(maxPossiblePct),
    weights: norm,
  };
}

export function computeSeeMarksForPercentage(subject, targetPct, weightage) {
  const comp = computeComponentBreakdown(subject, weightage);
  const seeWeight = comp.weights.see;
  if (seeWeight <= 0) return null;

  const neededContrib = targetPct - comp.fixedContrib;
  if (neededContrib <= 0) return 0;

  const rawSee = (neededContrib / seeWeight) * comp.seeMax;
  const ceiled = Math.max(0, Math.ceil(rawSee - 1e-6));
  if (ceiled > comp.seeMax) return null;
  return ceiled;
}

export function isSubjectExcluded(subject) {
  if (!subject) return true;
  if (subject.isAudit) return true;
  if (subject.excludedGrade && EXCLUDED_GRADES.has(String(subject.excludedGrade).toUpperCase())) {
    return true;
  }
  return false;
}

export function computeSubjectOutcome(subject, weightage) {
  const credits = Math.max(0, Number(subject.credits) || 0);
  const excluded = isSubjectExcluded(subject);
  const mode = subject.inputMode === "points"
    ? "points"
    : subject.hasSEE
      ? (subject.inputMode === "marks" ? "marks" : "components")
      : "marks";

  let hasScore = false;
  let percentage = null;
  let gradeObj = null;
  let gradePoint = 0;
  let component = null;
  let seeForNext = null;
  let nextBracket = null;

  if (mode === "points") {
    if (isFilled(subject.gradePoint)) {
      hasScore = true;
      gradePoint = clamp(subject.gradePoint, 0, 10);
      gradeObj = getGradeFromPoint(gradePoint);
    }
  } else if (mode === "components" && subject.hasSEE) {
    component = computeComponentBreakdown(subject, weightage);
    if (component.hasAny) {
      hasScore = true;
      percentage = component.totalPct;
      gradeObj = getGradeFromPercentage(percentage);
      gradePoint = gradeObj.points;
      nextBracket = getNextGradeBracket(gradeObj.grade);
      if (nextBracket) {
        const targetSee = computeSeeMarksForPercentage(subject, nextBracket.min, weightage);
        seeForNext = targetSee !== null
          ? {
              grade: nextBracket.grade,
              points: nextBracket.points,
              targetPct: nextBracket.min,
              requiredSee: targetSee,
              deltaSee: Math.max(0, targetSee - component.seeVal),
              reachable: true,
            }
          : {
              grade: nextBracket.grade,
              points: nextBracket.points,
              targetPct: nextBracket.min,
              requiredSee: null,
              deltaSee: null,
              reachable: false,
            };
      }
    }
  } else if (isFilled(subject.marks)) {
    const maxMarks = Math.max(1, Number(subject.maxMarks) || 100);
    const rawMarks = clamp(subject.marks, 0, maxMarks);
    hasScore = true;
    percentage = round2(clamp((rawMarks / maxMarks) * 100, 0, 100));
    gradeObj = getGradeFromPercentage(percentage);
    gradePoint = gradeObj.points;
    nextBracket = getNextGradeBracket(gradeObj.grade);
    if (nextBracket) {
      const reqRaw = Math.ceil((nextBracket.min / 100) * maxMarks - 1e-6);
      seeForNext = {
        grade: nextBracket.grade,
        points: nextBracket.points,
        targetPct: nextBracket.min,
        requiredRaw: reqRaw,
        maxMarks,
        deltaRaw: round2(Math.max(0, reqRaw - rawMarks)),
        deltaPct: round2(Math.max(0, nextBracket.min - percentage)),
        reachable: reqRaw <= maxMarks,
      };
    }
  }

  const counted = !excluded && credits > 0 && hasScore;
  const weightedPoints = counted ? credits * gradePoint : 0;

  return {
    id: subject.id,
    credits,
    mode,
    excluded,
    excludedLabel: subject.isAudit && !subject.excludedGrade ? "Audit" : subject.excludedGrade || "",
    hasScore,
    counted,
    percentage,
    grade: gradeObj ? gradeObj.grade : null,
    gradeLabel: gradeObj ? gradeObj.label : "Unscored",
    colorKey: gradeObj ? gradeObj.colorKey : null,
    gradePoint: hasScore ? gradePoint : null,
    weightedPoints: round2(weightedPoints),
    component,
    nextBracket,
    seeForNext,
  };
}

export function gpaToEquivalentPercentage(gpa) {
  if (gpa === null || gpa === undefined || !Number.isFinite(Number(gpa))) return null;
  const safe = clamp(gpa, 0, 10);
  if (safe <= 0) return 0;
  return round2(clamp((safe - 0.75) * 10, 0, 100));
}

export function getNextMilestone(gpa) {
  if (gpa === null || gpa === undefined || !Number.isFinite(Number(gpa))) return null;
  const safe = clamp(gpa, 0, 10);
  const milestones = [5.0, 6.0, 6.5, 7.0, 7.5, 8.0, 8.5, 9.0, 9.5, 10.0];
  for (const m of milestones) {
    if (safe + 1e-6 < m) {
      return { target: m, delta: round2(m - safe), reachedMax: false };
    }
  }
  return { target: 10.0, delta: 0, reachedMax: true };
}

export function calculateSGPA(subjects = [], weightage) {
  let registeredCredits = 0;
  let totalCredits = 0;
  let auditCredits = 0;
  let totalPoints = 0;
  let scoredCount = 0;
  let eligibleCount = 0;
  const outcomes = {};
  const breakdownMap = Object.fromEntries(
    DSU_GRADE_SCALE.map((g) => [g.grade, { grade: g.grade, colorKey: g.colorKey, points: g.points, credits: 0, count: 0 }])
  );

  for (const sub of subjects) {
    if (!sub) continue;
    const outcome = computeSubjectOutcome(sub, weightage);
    outcomes[sub.id] = outcome;
    if (outcome.excluded) {
      auditCredits += outcome.credits;
      continue;
    }
    if (outcome.credits > 0) {
      registeredCredits += outcome.credits;
      eligibleCount += 1;
      if (outcome.hasScore) {
        totalCredits += outcome.credits;
        totalPoints += outcome.weightedPoints;
        scoredCount += 1;
        if (outcome.grade && breakdownMap[outcome.grade]) {
          breakdownMap[outcome.grade].credits += outcome.credits;
          breakdownMap[outcome.grade].count += 1;
        }
      }
    }
  }

  const hasAnyScore = totalCredits > 0;
  const sgpa = hasAnyScore ? round2(totalPoints / totalCredits) : null;
  const breakdown = DSU_GRADE_SCALE.map((g) => ({
    ...breakdownMap[g.grade],
    pct: hasAnyScore ? round2((breakdownMap[g.grade].credits / totalCredits) * 100) : 0,
  })).filter((entry) => entry.credits > 0);

  return {
    hasAnyScore,
    sgpa,
    registeredCredits: round2(registeredCredits),
    totalCredits: round2(totalCredits),
    auditCredits: round2(auditCredits),
    totalPoints: round2(totalPoints),
    scoredCount,
    eligibleCount,
    equivalentPct: hasAnyScore ? gpaToEquivalentPercentage(sgpa) : null,
    milestone: hasAnyScore ? getNextMilestone(sgpa) : null,
    breakdown,
    outcomes,
  };
}

export function calculateCGPA(semesters = [], liveSemester = null) {
  const validRows = [];

  for (const sem of semesters) {
    if (!sem) continue;
    const credits = Math.max(0, Number(sem.credits) || 0);
    if (!isFilled(sem.sgpa) || credits <= 0) continue;
    validRows.push({
      id: sem.id,
      label: sem.label || "Semester",
      credits: round2(credits),
      sgpa: round2(clamp(sem.sgpa, 0, 10)),
      isLive: false,
    });
  }

  if (liveSemester && Number(liveSemester.credits) > 0 && isFilled(liveSemester.sgpa)) {
    validRows.push({
      id: "live-current",
      label: liveSemester.label || "Current (Live)",
      credits: round2(Number(liveSemester.credits)),
      sgpa: round2(clamp(liveSemester.sgpa, 0, 10)),
      isLive: true,
    });
  }

  const totalCredits = validRows.reduce((sum, r) => sum + r.credits, 0);
  const totalWeighted = validRows.reduce((sum, r) => sum + r.credits * r.sgpa, 0);
  const hasAnyScore = totalCredits > 0;
  const cgpa = hasAnyScore ? round2(totalWeighted / totalCredits) : null;

  return {
    hasAnyScore,
    cgpa,
    totalCredits: round2(totalCredits),
    equivalentPct: hasAnyScore ? gpaToEquivalentPercentage(cgpa) : null,
    milestone: hasAnyScore ? getNextMilestone(cgpa) : null,
    rows: validRows,
  };
}

export function getSubjectWeightImpact(credits, totalCredits) {
  if (!totalCredits || totalCredits <= 0 || !credits || credits <= 0) return 0;
  return round2(credits / totalCredits);
}

export function applyWhatIfScenario(subjects, seeRatio) {
  return subjects.map((sub) => {
    if (!sub || !sub.hasSEE || isSubjectExcluded(sub)) return sub;
    const seeMax = Math.max(1, Number(sub.seeMax) || 80);
    const nextSee = Math.round(clamp(seeMax * seeRatio, 0, seeMax));
    return {
      ...sub,
      inputMode: "components",
      seePredicted: nextSee,
    };
  });
}

/**
 * Reverse "Target SGPA" solver supporting:
 * - strategy: "strength" (default, CIE%-weighted w/ 40% SEE floor),
 *             "balanced" (minimizes peak SEE% across exams w/ 40% SEE floor),
 *             "min-marks" (strictly minimizes total raw SEE marks)
 * - Row locking: subjects with `seeLocked: true` stay pinned at their current SEE marks.
 */
export function solveTargetSGPA(subjects, targetSgpa, weightage, options = {}) {
  const strategy = options.strategy || "strength";
  const usePassFloor = strategy !== "min-marks";
  const target = clamp(targetSgpa, 0, 10);
  const active = subjects.filter((s) => s && !isSubjectExcluded(s) && Number(s.credits) > 0);
  const totalCredits = active.reduce((sum, s) => sum + Number(s.credits), 0);

  if (totalCredits <= 0) {
    return { status: "empty", target, strategy, maxAchievable: 0, allocations: {} };
  }

  const allSeeCourses = active.filter((s) => s.hasSEE);
  if (allSeeCourses.length === 0) {
    const current = calculateSGPA(subjects, weightage).sgpa ?? 0;
    return {
      status: current + 1e-6 >= target ? "achieved" : "no-see",
      target,
      strategy,
      currentSgpa: current,
      maxAchievable: current,
      allocations: {},
    };
  }

  const unlocked = allSeeCourses.filter((s) => !s.seeLocked);
  const locked = allSeeCourses.filter((s) => Boolean(s.seeLocked));

  // Only require MSE & INT on unlocked courses we are solving for
  const missingInternals = unlocked.filter(
    (s) => !isFilled(s.mse) || !isFilled(s.internals)
  );
  if (unlocked.length > 0 && missingInternals.length === unlocked.length) {
    return {
      status: "needs-internals",
      target,
      strategy,
      missingCount: missingInternals.length,
      maxAchievable: null,
      allocations: {},
    };
  }
  if (missingInternals.length > 0) {
    return {
      status: "incomplete-internals",
      target,
      strategy,
      missingCount: missingInternals.length,
      maxAchievable: null,
      allocations: {},
    };
  }

  // Fixed points from non-SEE courses + locked SEE courses
  let fixedPoints = 0;
  let fixedCredits = 0;
  const unlockedIds = new Set(unlocked.map((s) => s.id));
  for (const sub of active) {
    if (!unlockedIds.has(sub.id)) {
      const outcome = computeSubjectOutcome(sub, weightage);
      if (outcome.hasScore) {
        fixedPoints += outcome.weightedPoints;
        fixedCredits += Number(sub.credits);
      }
    }
  }

  // If every SEE course is locked, simply evaluate the pinned state
  if (unlocked.length === 0) {
    const lockedSgpa = fixedCredits > 0 ? round2(fixedPoints / fixedCredits) : 0;
    const allocations = {};
    for (const sub of locked) {
      const out = computeSubjectOutcome(sub, weightage);
      const seeMax = Math.max(1, Number(sub.seeMax) || 80);
      allocations[sub.id] = {
        grade: out.grade || "—",
        points: out.gradePoint ?? 0,
        requiredSee: isFilled(sub.seePredicted) ? clamp(sub.seePredicted, 0, seeMax) : 0,
        seeMax,
        deltaSee: 0,
        locked: true,
      };
    }
    return {
      status: lockedSgpa + 1e-6 >= target ? "achieved" : "unreachable",
      target,
      strategy,
      solvedSgpa: lockedSgpa,
      maxAchievable: lockedSgpa,
      shortfall: Math.max(0, round2(target - lockedSgpa)),
      allocations,
    };
  }

  // Build achievable discrete grade states per unlocked course
  const optionsBySub = unlocked.map((sub) => {
    const comp = computeComponentBreakdown(sub, weightage);
    const cieWeightSum = comp.weights.mse + comp.weights.internals;
    const ciePct = cieWeightSum > 0 ? round2((comp.fixedContrib / cieWeightSum) * 100) : 0;
    const minPassSee = usePassFloor ? Math.ceil(comp.seeMax * 0.4 - 1e-6) : 0;
    const states = [];
    const seenGrades = new Set();

    for (let i = DSU_GRADE_SCALE.length - 1; i >= 0; i--) {
      const band = DSU_GRADE_SCALE[i];
      const rawReqSee = band.min === 0 ? 0 : computeSeeMarksForPercentage(sub, band.min, weightage);
      if (rawReqSee === null || rawReqSee > comp.seeMax) continue;
      // Enforce minimum passing SEE floor (e.g. 32/80) when floor is enabled
      const effectiveSee = Math.max(minPassSee, rawReqSee);
      if (effectiveSee > comp.seeMax) continue;
      // With the floor applied, check what grade that score actually yields
      const actualPct = comp.fixedContrib + (effectiveSee / comp.seeMax) * comp.weights.see;
      const actualBand = getGradeFromPercentage(actualPct);
      if (!seenGrades.has(actualBand.grade)) {
        seenGrades.add(actualBand.grade);
        states.push({
          grade: actualBand.grade,
          points: actualBand.points,
          requiredSee: effectiveSee,
          seeMax: comp.seeMax,
          seeRatio: effectiveSee / comp.seeMax,
        });
      }
    }

    if (states.length === 0) {
      const fallbackSee = Math.min(comp.seeMax, usePassFloor ? minPassSee : comp.seeMax);
      const fallbackPct = comp.fixedContrib + (fallbackSee / comp.seeMax) * comp.weights.see;
      const maxGrade = getGradeFromPercentage(fallbackPct);
      states.push({
        grade: maxGrade.grade,
        points: maxGrade.points,
        requiredSee: fallbackSee,
        seeMax: comp.seeMax,
        seeRatio: fallbackSee / comp.seeMax,
      });
    }

    states.sort((a, b) => a.points - b.points || a.requiredSee - b.requiredSee);
    return { sub, states, currentIdx: 0, ciePct };
  });

  // Sort by strategy priority:
  // - strength: highest CIE% first, ties broken by credits desc
  // - balanced / min-marks: credits desc, ties broken by CIE% desc
  optionsBySub.sort((a, b) => {
    if (strategy === "strength") {
      if (Math.abs(b.ciePct - a.ciePct) > 0.05) return b.ciePct - a.ciePct;
      return Number(b.sub.credits) - Number(a.sub.credits);
    }
    if (Number(b.sub.credits) !== Number(a.sub.credits)) {
      return Number(b.sub.credits) - Number(a.sub.credits);
    }
    return b.ciePct - a.ciePct;
  });

  const countedCredits =
    fixedCredits + optionsBySub.reduce((s, e) => s + Number(e.sub.credits), 0);
  const getPoints = () =>
    fixedPoints +
    optionsBySub.reduce((sum, e) => sum + Number(e.sub.credits) * e.states[e.currentIdx].points, 0);
  const maxPoints =
    fixedPoints +
    optionsBySub.reduce((sum, e) => sum + Number(e.sub.credits) * e.states[e.states.length - 1].points, 0);
  const maxAchievable = round2(maxPoints / countedCredits);
  const requiredPoints = target * countedCredits - 1e-6;

  // Start every unlocked course at its lowest passing-floor state
  for (const entry of optionsBySub) {
    const passIdx = entry.states.findIndex((st) => st.points >= 4);
    entry.currentIdx = passIdx >= 0 ? passIdx : 0;
  }

  let guard = 0;
  while (getPoints() < requiredPoints && guard < 250) {
    guard++;

    if (strategy === "strength") {
      // Push the strongest CIE% subject all the way up before moving to weaker ones
      const next = optionsBySub.find((e) => e.currentIdx < e.states.length - 1);
      if (!next) break;
      next.currentIdx += 1;
    } else if (strategy === "balanced") {
      // Pick the upgrade whose resulting SEE% is lowest (minimizes peak exam score)
      let best = null;
      let bestScore = Infinity;
      for (const entry of optionsBySub) {
        if (entry.currentIdx >= entry.states.length - 1) continue;
        const cand = entry.states[entry.currentIdx + 1];
        const metric = cand.seeRatio;
        if (metric < bestScore - 1e-6 || (Math.abs(metric - bestScore) <= 1e-6 && entry.ciePct > (best?.ciePct ?? -1))) {
          bestScore = metric;
          best = entry;
        }
      }
      if (!best) break;
      best.currentIdx += 1;
    } else {
      // "min-marks": choose the upgrade with lowest incremental raw SEE marks per weighted point
      let best = null;
      let bestCost = Infinity;
      for (const entry of optionsBySub) {
        if (entry.currentIdx >= entry.states.length - 1) continue;
        const cur = entry.states[entry.currentIdx];
        const cand = entry.states[entry.currentIdx + 1];
        const dPts = Number(entry.sub.credits) * (cand.points - cur.points);
        const dSee = Math.max(0, cand.requiredSee - cur.requiredSee);
        const cost = dPts > 0 ? dSee / dPts : Infinity;
        if (cost < bestCost - 1e-6) {
          bestCost = cost;
          best = entry;
        }
      }
      if (!best) break;
      best.currentIdx += 1;
    }
  }

  // Trim any unnecessary overshoot from lowest-priority courses back down
  const trimOrder = [...optionsBySub].reverse();
  for (const entry of trimOrder) {
    while (entry.currentIdx > 0) {
      const prevPoints = entry.states[entry.currentIdx - 1].points;
      const curPoints = entry.states[entry.currentIdx].points;
      const drop = Number(entry.sub.credits) * (curPoints - prevPoints);
      if (getPoints() - drop >= requiredPoints) {
        entry.currentIdx -= 1;
      } else {
        break;
      }
    }
  }

  const solvedSgpa = round2(getPoints() / countedCredits);
  const allocations = {};

  for (const entry of optionsBySub) {
    const chosen = entry.states[entry.currentIdx];
    const currentSee = isFilled(entry.sub.seePredicted) ? clamp(entry.sub.seePredicted, 0, chosen.seeMax) : 0;
    allocations[entry.sub.id] = {
      grade: chosen.grade,
      points: chosen.points,
      requiredSee: chosen.requiredSee,
      seeMax: chosen.seeMax,
      deltaSee: chosen.requiredSee - currentSee,
      ciePct: entry.ciePct,
      locked: false,
    };
  }

  for (const sub of locked) {
    const out = computeSubjectOutcome(sub, weightage);
    const seeMax = Math.max(1, Number(sub.seeMax) || 80);
    allocations[sub.id] = {
      grade: out.grade || "—",
      points: out.gradePoint ?? 0,
      requiredSee: isFilled(sub.seePredicted) ? clamp(sub.seePredicted, 0, seeMax) : 0,
      seeMax,
      deltaSee: 0,
      locked: true,
    };
  }

  if (maxPoints + 1e-6 < requiredPoints) {
    return {
      status: "unreachable",
      target,
      strategy,
      solvedSgpa: maxAchievable,
      maxAchievable,
      shortfall: round2(target - maxAchievable),
      allocations,
    };
  }

  return {
    status: "reachable",
    target,
    strategy,
    solvedSgpa,
    maxAchievable,
    shortfall: 0,
    allocations,
  };
}

/**
 * Computes the exact mark values & slider percentages (0..100%) where each
 * grade bracket begins for a specific field (`mse`, `internals`, `seePredicted`, `marks`),
 * dynamically taking into account the OTHER entered marks on the course.
 */
export function computeFieldGradeTicks(subject, field, weightage) {
  if (!subject) return [];
  const ticks = [];

  if (field === "marks") {
    const maxMarks = Math.max(1, Number(subject.maxMarks) || 100);
    for (let i = DSU_GRADE_SCALE.length - 1; i >= 0; i--) {
      const band = DSU_GRADE_SCALE[i];
      if (band.min <= 0) continue;
      const req = Math.ceil((band.min / 100) * maxMarks - 1e-6);
      if (req <= maxMarks) {
        ticks.push({
          grade: band.grade,
          colorKey: band.colorKey,
          value: req,
          max: maxMarks,
          pct: clamp((req / maxMarks) * 100, 0, 100),
        });
      }
    }
    return ticks;
  }

  const comp = computeComponentBreakdown(subject, weightage);
  let fieldWeight;
  let fieldMax;
  let otherContrib;

  if (field === "mse") {
    fieldWeight = comp.weights.mse;
    fieldMax = comp.mseMax;
    otherContrib = comp.internalsContrib + comp.seeContrib;
  } else if (field === "internals") {
    fieldWeight = comp.weights.internals;
    fieldMax = comp.internalsMax;
    otherContrib = comp.mseContrib + comp.seeContrib;
  } else if (field === "seePredicted") {
    fieldWeight = comp.weights.see;
    fieldMax = comp.seeMax;
    otherContrib = comp.mseContrib + comp.internalsContrib;
  } else {
    return [];
  }

  if (fieldWeight <= 0) return [];

  for (let i = DSU_GRADE_SCALE.length - 1; i >= 0; i--) {
    const band = DSU_GRADE_SCALE[i];
    if (band.min <= 0) continue;
    const needed = band.min - otherContrib;
    if (needed <= 0) continue; // Already passed this grade from the other components
    const rawVal = (needed / fieldWeight) * fieldMax;
    const step = field === "seePredicted" ? 1 : 0.5;
    const reqVal = Math.ceil((rawVal - 1e-6) / step) * step;
    if (reqVal <= fieldMax && reqVal >= 0) {
      ticks.push({
        grade: band.grade,
        colorKey: band.colorKey,
        value: round2(reqVal),
        max: fieldMax,
        pct: clamp((reqVal / fieldMax) * 100, 0, 100),
      });
    }
  }

  return ticks;
}

/**
 * Formats a clean shareable summary string for clipboard copy.
 */
export function formatCopySummary({ mode, sgpaResult, cgpaResult, subjects, selectionLabel, weightageLabel }) {
  const lines = ["DSU Hub — SGPA / CGPA Summary"];

  if (mode === "sgpa") {
    if (selectionLabel) lines.push(`Curriculum: ${selectionLabel}`);
    lines.push(`Weightage: ${weightageLabel}`);
    lines.push(`SGPA: ${sgpaResult.hasAnyScore ? sgpaResult.sgpa.toFixed(2) : "—"} / 10.00`);
    lines.push(`Scored Credits: ${sgpaResult.totalCredits} / ${sgpaResult.registeredCredits}`);
    lines.push(`Equivalent %: ${sgpaResult.equivalentPct !== null ? `${sgpaResult.equivalentPct.toFixed(2)}%` : "—"}`);
    lines.push("");
    lines.push("Subjects:");
    for (const sub of subjects) {
      const out = sgpaResult.outcomes[sub.id];
      if (!out) continue;
      if (out.excluded) {
        lines.push(`• ${sub.code || sub.name}: ${out.credits} cr — ${out.excludedLabel} (excluded)`);
      } else if (!out.hasScore) {
        lines.push(`• ${sub.code || sub.name}: ${out.credits} cr — Not entered`);
      } else {
        const rawInfo = out.mode === "marks" && out.percentage !== null && Number(sub.maxMarks || 100) !== 100
          ? `${sub.marks}/${sub.maxMarks} (${out.percentage.toFixed(1)}%) · `
          : out.percentage !== null
            ? `${out.percentage.toFixed(1)}% · `
            : "";
        lines.push(`• ${sub.code || sub.name}: ${out.credits} cr — ${rawInfo}${out.grade} (${out.gradePoint})`);
      }
    }
  } else {
    lines.push(`CGPA: ${cgpaResult.hasAnyScore ? cgpaResult.cgpa.toFixed(2) : "—"} / 10.00`);
    lines.push(`Total Credits: ${cgpaResult.totalCredits}`);
    lines.push(`Equivalent %: ${cgpaResult.equivalentPct !== null ? `${cgpaResult.equivalentPct.toFixed(2)}%` : "—"}`);
    lines.push("");
    lines.push("Semesters:");
    for (const row of cgpaResult.rows) {
      lines.push(`• ${row.label}${row.isLive ? " (predicted)" : ""}: ${row.credits} cr — SGPA ${row.sgpa.toFixed(2)}`);
    }
  }

  return lines.join("\n");
}
