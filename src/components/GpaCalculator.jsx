import { useEffect, useMemo, useState } from "react";
import { Calculator, GraduationCap, Plus, RotateCcw, Trash2 } from "lucide-react";
import {
  BRANCH_OPTIONS,
  CYCLE_OPTIONS,
  DEFAULT_COMPLETED_SEMESTERS,
  DEFAULT_SELECTION,
  DSU_GRADE_SCALE,
  GPA_STORAGE_KEY,
  SEMESTER_OPTIONS,
  cloneCurriculumSubjects,
  getCurriculumKey,
  getSeededCurriculum,
  getYearForSemester,
  isCycleSemester,
  isSelectionComplete,
} from "../data/gpaCurriculum";
import {
  calculateCGPA,
  calculateRequiredSemesterSGPA,
  calculateSGPA,
  computeComponentBreakdown,
  computeModulesToStudy,
  getSubjectWeightage,
  isValidMarkExpression,
  parseMarkExpression,
  round2,
} from "../lib/gpaCalculations";
import "./GpaCalculator.css";

const TARGET_GRADE_BANDS = DSU_GRADE_SCALE.filter((g) => g.points >= 4);
const COURSE_DEFAULT_WEIGHTAGE = { id: "course-default", mse: 20, internals: 40, see: 40 };

function createDefaultState() {
  return {
    mode: "sgpa",
    selection: { ...DEFAULT_SELECTION },
    globalEntryMode: "separate", // "separate" (MSE + CIA) | "combined" (/60)
    subjectsByKey: {},
    completedSemesters: DEFAULT_COMPLETED_SEMESTERS.map((s) => ({ ...s })),
    planner: { currentCgpa: "", targetCgpa: "", semester: "3" },
  };
}

function loadInitialState() {
  const base = createDefaultState();
  try {
    const raw = localStorage.getItem(GPA_STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return base;
    return {
      ...base,
      mode: parsed.mode === "cgpa" ? "cgpa" : "sgpa",
      selection: parsed.selection && typeof parsed.selection === "object"
        ? { ...base.selection, ...parsed.selection }
        : base.selection,
      globalEntryMode: parsed.globalEntryMode === "combined" ? "combined" : "separate",
      subjectsByKey: parsed.subjectsByKey && typeof parsed.subjectsByKey === "object"
        ? parsed.subjectsByKey
        : {},
      completedSemesters: Array.isArray(parsed.completedSemesters)
        ? parsed.completedSemesters
        : base.completedSemesters,
      planner: parsed.planner && typeof parsed.planner === "object"
        ? { ...base.planner, ...parsed.planner }
        : base.planner,
    };
  } catch {
    return base;
  }
}

function getBadgeTone(grade) {
  if (!grade) return "idle";
  if (grade === "O" || grade === "A+") return "good";
  if (grade === "A" || grade === "B+" || grade === "B") return "mid";
  return "bad";
}

function getMonogram(code, name) {
  const clean = (code || name || "DS").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  return clean.slice(0, 2) || "DS";
}

function getEffectiveGrade(sub, plan, outcome) {
  if (outcome?.hasScore && outcome?.grade) {
    return { grade: outcome.grade, points: outcome.gradePoint };
  }
  if (plan?.grade) {
    return { grade: plan.grade, points: plan.points };
  }
  return null;
}

export default function GpaCalculator() {
  const [state, setState] = useState(loadInitialState);
  const [showAddCourse, setShowAddCourse] = useState(false);
  const [newCourse, setNewCourse] = useState({ name: "", code: "", credits: "3", hasSEE: true, maxMarks: "100" });

  useEffect(() => {
    try {
      localStorage.setItem(GPA_STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota restrictions
    }
  }, [state]);

  const { mode, selection, globalEntryMode, subjectsByKey, completedSemesters, planner } = state;
  const isCycleSem = isCycleSemester(selection.semester);
  const selectionReady = isSelectionComplete(selection);
  const currentKey = getCurriculumKey(selection);
  const seeded = useMemo(() => getSeededCurriculum(selection), [selection]);

  const subjects = useMemo(() => {
    if (!selectionReady) return [];
    if (Array.isArray(subjectsByKey[currentKey])) return subjectsByKey[currentKey];
    return cloneCurriculumSubjects(selection).map((s) => ({
      ...s,
      targetGrade: s.targetGrade || (s.hasSEE ? "A+" : ""),
    }));
  }, [selectionReady, subjectsByKey, currentKey, selection]);

  // Use exact active entry mode when evaluating each subject
  const effectiveSubjects = useMemo(
    () =>
      subjects.map((sub) =>
        sub.hasSEE ? { ...sub, internalEntryMode: globalEntryMode } : sub
      ),
    [subjects, globalEntryMode]
  );

  const sgpaResult = useMemo(
    () => calculateSGPA(effectiveSubjects, COURSE_DEFAULT_WEIGHTAGE),
    [effectiveSubjects]
  );

  // Estimated SGPA also considering chosen Target Grade when SEE isn't typed yet
  const predictedSummary = useMemo(() => {
    let earnedCredits = 0;
    let totalWeighted = 0;
    let totalCredits = 0;

    for (const sub of effectiveSubjects) {
      const cr = Number(sub.credits) || 0;
      if (cr <= 0 || sub.isAudit || sub.excludedGrade) continue;
      totalCredits += cr;
      const outcome = sgpaResult.outcomes[sub.id];
      const hasInternals = sub.hasSEE
        ? computeComponentBreakdown(sub, COURSE_DEFAULT_WEIGHTAGE).fixedContrib > 0 ||
          (globalEntryMode === "combined" ? String(sub.combinedInternals || "").trim() !== "" : (String(sub.mse || "").trim() !== "" || String(sub.internals || "").trim() !== ""))
        : false;
      const plan = sub.hasSEE && hasInternals
        ? computeModulesToStudy(sub, sub.targetGrade || "A+", COURSE_DEFAULT_WEIGHTAGE)
        : null;

      if (outcome?.hasScore && outcome.gradePoint !== null) {
        earnedCredits += cr;
        totalWeighted += cr * outcome.gradePoint;
      } else if (plan?.reachable && !sub.seePredicted) {
        earnedCredits += cr;
        totalWeighted += cr * plan.points;
      }
    }

    const sgpa = earnedCredits > 0 ? round2(totalWeighted / earnedCredits) : null;
    const eqPct = sgpa !== null ? round2(Math.max(0, Math.min(100, (sgpa - 0.75) * 10))) : null;
    return { sgpa, earnedCredits, totalCredits, eqPct };
  }, [effectiveSubjects, sgpaResult, globalEntryMode]);

  const cgpaResult = useMemo(
    () => calculateCGPA(completedSemesters, null),
    [completedSemesters]
  );

  const plannerResult = useMemo(
    () => calculateRequiredSemesterSGPA(planner),
    [planner]
  );

  const updateSelection = (field, value) => {
    const next = { ...selection, [field]: value };
    if (field === "semester") {
      next.year = getYearForSemester(value);
      if (isCycleSemester(value)) {
        if (next.cycle !== "chemistry" && next.cycle !== "physics") next.cycle = "chemistry";
      } else {
        next.cycle = "regular";
        if (!next.branch) next.branch = BRANCH_OPTIONS[0]?.id || "cse";
      }
    }
    setState((prev) => ({ ...prev, selection: next }));
  };

  const updateSubject = (id, patch) => {
    setState((prev) => {
      const baseList = Array.isArray(prev.subjectsByKey[currentKey])
        ? prev.subjectsByKey[currentKey]
        : cloneCurriculumSubjects(selection).map((s) => ({
            ...s,
            targetGrade: s.targetGrade || (s.hasSEE ? "A+" : ""),
          }));
      return {
        ...prev,
        subjectsByKey: {
          ...prev.subjectsByKey,
          [currentKey]: baseList.map((s) => (s.id === id ? { ...s, ...patch } : s)),
        },
      };
    });
  };

  const handleMarkChange = (id, field, raw, maxVal) => {
    if (!isValidMarkExpression(raw)) return;
    const val = parseMarkExpression(raw);
    if (!raw.includes("+") && val !== null && val > maxVal) {
      updateSubject(id, { [field]: String(maxVal) });
      return;
    }
    updateSubject(id, { [field]: raw });
  };

  const handleAddCourse = (e) => {
    e.preventDefault();
    if (!newCourse.name.trim()) return;
    const id = `custom_${Date.now()}`;
    const hasSEE = Boolean(newCourse.hasSEE);
    const maxMarks = Math.max(10, Number(newCourse.maxMarks) || 100);
    const added = {
      id,
      code: newCourse.code.trim().toUpperCase(),
      name: newCourse.name.trim(),
      credits: Math.max(1, Number(newCourse.credits) || 3),
      hasSEE,
      mseMax: 40,
      mseScale: 30,
      internalsMax: 30,
      internalsScale: 30,
      seeMax: 80,
      seeScale: 40,
      modules: 5,
      marksPerModule: 16,
      maxMarks,
      mse: "",
      internals: "",
      combinedInternals: "",
      seePredicted: "",
      marks: "",
      targetGrade: hasSEE ? "A+" : "",
      internalEntryMode: globalEntryMode,
      isCustom: true,
    };
    setState((prev) => {
      const baseList = Array.isArray(prev.subjectsByKey[currentKey])
        ? prev.subjectsByKey[currentKey]
        : cloneCurriculumSubjects(selection).map((s) => ({
            ...s,
            targetGrade: s.targetGrade || (s.hasSEE ? "A+" : ""),
          }));
      return {
        ...prev,
        subjectsByKey: {
          ...prev.subjectsByKey,
          [currentKey]: [...baseList, added],
        },
      };
    });
    setNewCourse({ name: "", code: "", credits: "3", hasSEE: true, maxMarks: "100" });
    setShowAddCourse(false);
  };

  const deleteCourse = (id) => {
    setState((prev) => ({
      ...prev,
      subjectsByKey: {
        ...prev.subjectsByKey,
        [currentKey]: (prev.subjectsByKey[currentKey] || []).filter((s) => s.id !== id),
      },
    }));
  };

  const handleReset = () => {
    if (!selectionReady) return;
    const fresh = cloneCurriculumSubjects(selection).map((s) => ({
      ...s,
      targetGrade: s.targetGrade || (s.hasSEE ? "A+" : ""),
    }));
    setState((prev) => ({
      ...prev,
      subjectsByKey: { ...prev.subjectsByKey, [currentKey]: fresh },
    }));
  };

  const updateSemesterRow = (id, patch) => {
    setState((prev) => ({
      ...prev,
      completedSemesters: prev.completedSemesters.map((r) => (r.id === id ? { ...r, ...patch } : r)),
    }));
  };

  const addSemesterRow = () => {
    const nextIdx = completedSemesters.length + 1;
    setState((prev) => ({
      ...prev,
      completedSemesters: [
        ...prev.completedSemesters,
        { id: `sem_${Date.now()}`, label: `Semester ${nextIdx}`, credits: "20", sgpa: "" },
      ],
    }));
  };

  const removeSemesterRow = (id) => {
    setState((prev) => ({
      ...prev,
      completedSemesters: prev.completedSemesters.filter((r) => r.id !== id),
    }));
  };

  return (
    <div className="sgpa-page">
      {/* Clean Monochrome Hero matching DSU Hub */}
      <section className="sgpa-hero">
        <div className="sgpa-hero-inner">
          <div className="sgpa-pill">
            <GraduationCap size={14} /> DSU Grade Predictor
          </div>
          <h1>SGPA &amp; CGPA Calculator</h1>
          <p>
            Enter your MSE &amp; CIA marks (or Combined /60) and pick your target grade to see exactly how much you need in SEE and how many modules to study.
          </p>

          <div className="sgpa-mode-tabs" role="tablist" aria-label="Calculator mode">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "sgpa"}
              className={mode === "sgpa" ? "active" : ""}
              onClick={() => setState((prev) => ({ ...prev, mode: "sgpa" }))}
            >
              <Calculator size={15} /> SGPA &amp; SEE Predictor
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "cgpa"}
              className={mode === "cgpa" ? "active" : ""}
              onClick={() => setState((prev) => ({ ...prev, mode: "cgpa" }))}
            >
              <GraduationCap size={15} /> CGPA Calculator
            </button>
          </div>
        </div>
      </section>

      <div className="sgpa-container">
        {mode === "sgpa" ? (
          <>
            {/* Simple Top Controls Bar */}
            <section className="sgpa-controls-card">
              <div className="sgpa-controls-row">
                <label className="sgpa-field">
                  <span>Semester</span>
                  <select
                    value={selection.semester}
                    onChange={(e) => updateSelection("semester", e.target.value)}
                  >
                    <option value="">Choose semester</option>
                    {SEMESTER_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </label>

                {isCycleSem ? (
                  <label className="sgpa-field">
                    <span>Cycle</span>
                    <select
                      value={selection.cycle}
                      onChange={(e) => updateSelection("cycle", e.target.value)}
                    >
                      <option value="">Choose cycle</option>
                      {CYCLE_OPTIONS.filter((c) => c.value !== "regular").map((opt) => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <label className="sgpa-field">
                    <span>Branch</span>
                    <select
                      value={selection.branch}
                      onChange={(e) => updateSelection("branch", e.target.value)}
                    >
                      <option value="">Choose branch</option>
                      {BRANCH_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>{opt.label}</option>
                      ))}
                    </select>
                  </label>
                )}

                <div className="sgpa-field">
                  <span>Internal Entry Mode</span>
                  <div className="sgpa-seg" role="group" aria-label="Internal marks entry mode">
                    <button
                      type="button"
                      className={globalEntryMode === "separate" ? "active" : ""}
                      onClick={() => setState((prev) => ({ ...prev, globalEntryMode: "separate" }))}
                    >
                      MSE + CIA
                    </button>
                    <button
                      type="button"
                      className={globalEntryMode === "combined" ? "active" : ""}
                      onClick={() => setState((prev) => ({ ...prev, globalEntryMode: "combined" }))}
                    >
                      Combined /60
                    </button>
                  </div>
                </div>
              </div>

              <div className="sgpa-summary-strip">
                <div className="sgpa-stat">
                  <span>Predicted SGPA</span>
                  <strong>{predictedSummary.sgpa !== null ? predictedSummary.sgpa.toFixed(2) : "—"} <small>/ 10</small></strong>
                </div>
                <div className="sgpa-stat">
                  <span>Equivalent %</span>
                  <strong>{predictedSummary.eqPct !== null ? `${predictedSummary.eqPct.toFixed(1)}%` : "—"}</strong>
                </div>
                <div className="sgpa-stat">
                  <span>Credits</span>
                  <strong>{predictedSummary.earnedCredits} <small>/ {predictedSummary.totalCredits}</small></strong>
                </div>
                <div className="sgpa-strip-actions">
                  <button type="button" className="sgpa-btn-outline" onClick={() => setShowAddCourse((v) => !v)}>
                    <Plus size={14} /> Add Course
                  </button>
                  <button type="button" className="sgpa-btn-outline" onClick={handleReset} disabled={!selectionReady}>
                    <RotateCcw size={14} /> Reset
                  </button>
                </div>
              </div>
            </section>

            {/* Quick Add Course Form */}
            {showAddCourse && selectionReady && (
              <form className="sgpa-add-form" onSubmit={handleAddCourse}>
                <input
                  placeholder="Course name (e.g. Data Structures)"
                  value={newCourse.name}
                  onChange={(e) => setNewCourse((p) => ({ ...p, name: e.target.value }))}
                  required
                />
                <input
                  placeholder="Code (optional)"
                  value={newCourse.code}
                  onChange={(e) => setNewCourse((p) => ({ ...p, code: e.target.value }))}
                />
                <input
                  type="number"
                  min="1"
                  max="10"
                  placeholder="Credits"
                  value={newCourse.credits}
                  onChange={(e) => setNewCourse((p) => ({ ...p, credits: e.target.value }))}
                />
                <select
                  value={newCourse.hasSEE ? "see" : "internal"}
                  onChange={(e) => setNewCourse((p) => ({ ...p, hasSEE: e.target.value === "see" }))}
                >
                  <option value="see">Has SEE (/80)</option>
                  <option value="internal">Internal only</option>
                </select>
                {!newCourse.hasSEE && (
                  <input
                    type="number"
                    min="10"
                    max="200"
                    placeholder="Max marks"
                    value={newCourse.maxMarks}
                    onChange={(e) => setNewCourse((p) => ({ ...p, maxMarks: e.target.value }))}
                  />
                )}
                <button type="submit" className="sgpa-btn-primary">Add</button>
              </form>
            )}

            {/* Quick Empty State */}
            {!selectionReady ? (
              <section className="sgpa-empty">
                <GraduationCap size={30} />
                <h3>Pick your semester above</h3>
                <p>Select Sem 1 Physics/Chemistry or Sem 3 / Sem 5 branch to load your DSU courses.</p>
                <div className="sgpa-quick-picks">
                  <button type="button" onClick={() => setState((p) => ({ ...p, selection: { branch: "", year: "1", semester: "1", cycle: "chemistry" } }))}>
                    Sem 1 · Chemistry
                  </button>
                  <button type="button" onClick={() => setState((p) => ({ ...p, selection: { branch: "", year: "1", semester: "1", cycle: "physics" } }))}>
                    Sem 1 · Physics
                  </button>
                  <button type="button" onClick={() => setState((p) => ({ ...p, selection: { branch: "cse", year: "2", semester: "3", cycle: "regular" } }))}>
                    Sem 3 · CSE
                  </button>
                  <button type="button" onClick={() => setState((p) => ({ ...p, selection: { branch: "cse", year: "3", semester: "5", cycle: "regular" } }))}>
                    Sem 5 · CSE
                  </button>
                </div>
              </section>
            ) : subjects.length === 0 ? (
              <section className="sgpa-empty">
                <h3>No preset courses for this semester yet</h3>
                <p>{seeded ? "All courses were removed. Click Reset to restore." : "Use Add Course above to enter your subjects."}</p>
              </section>
            ) : (
              <div className="sgpa-card-grid">
                {effectiveSubjects.map((sub) => {
                  const outcome = sgpaResult.outcomes[sub.id];
                  const isSee = Boolean(sub.hasSEE);
                  const effW = getSubjectWeightage(sub, COURSE_DEFAULT_WEIGHTAGE);
                  const mseMax = Number(sub.mseMax) || 40;
                  const ciaMax = Number(sub.internalsMax) || 30;
                  const internalScaleMax = 60;
                  const seeMax = Number(sub.seeMax) || 80;
                  const marksMax = Number(sub.maxMarks) || 100;
                  const comp = isSee ? computeComponentBreakdown(sub, COURSE_DEFAULT_WEIGHTAGE) : null;
                  const hasInternals = isSee
                    ? globalEntryMode === "combined"
                      ? String(sub.combinedInternals || "").trim() !== ""
                      : String(sub.mse || "").trim() !== "" || String(sub.internals || "").trim() !== ""
                    : false;
                  const targetGrade = sub.targetGrade || "A+";
                  const plan = isSee && hasInternals
                    ? computeModulesToStudy(sub, targetGrade, COURSE_DEFAULT_WEIGHTAGE)
                    : null;
                  const badge = getEffectiveGrade(sub, plan, outcome);

                  // Quick "if you score X/80 → Grade Y" ladder
                  const gradeLadder = isSee && hasInternals
                    ? TARGET_GRADE_BANDS.map((band) => {
                        const bp = computeModulesToStudy(sub, band.grade, COURSE_DEFAULT_WEIGHTAGE);
                        if (!bp || (!bp.reachable && !bp.alreadySecured)) return null;
                        return {
                          grade: band.grade,
                          points: band.points,
                          needed: bp.alreadySecured ? 0 : bp.seeActual,
                          secured: bp.alreadySecured,
                        };
                      }).filter(Boolean)
                    : [];

                  const mseSum = typeof sub.mse === "string" && sub.mse.includes("+") ? parseMarkExpression(sub.mse) : null;
                  const ciaSum = typeof sub.internals === "string" && sub.internals.includes("+") ? parseMarkExpression(sub.internals) : null;
                  const combSum = typeof sub.combinedInternals === "string" && sub.combinedInternals.includes("+") ? parseMarkExpression(sub.combinedInternals) : null;

                  return (
                    <article key={sub.id} className="sgpa-course-card">
                      {/* Card Header (matching user's screenshot) */}
                      <div className="sgpa-card-head">
                        <div className="sgpa-card-title">
                          <span className="sgpa-mono">{getMonogram(sub.code, sub.name)}</span>
                          <div>
                            <h3>{sub.code || sub.name}</h3>
                            <p>{sub.code ? sub.name : isSee ? "Theory / SEE" : "Internal Only"}</p>
                          </div>
                          <span className="sgpa-cr-pill">{sub.credits} cr</span>
                        </div>
                        <div className="sgpa-head-right">
                          <span className={`sgpa-grade-badge ${getBadgeTone(badge?.grade)}`}>
                            {badge ? `${badge.grade} (${badge.points})` : "—"}
                          </span>
                          {sub.isCustom && (
                            <button
                              type="button"
                              className="sgpa-icon-del"
                              title="Remove custom course"
                              onClick={() => deleteCourse(sub.id)}
                            >
                              <Trash2 size={14} />
                            </button>
                          )}
                        </div>
                      </div>

                      {isSee ? (
                        <>
                          {/* Inputs */}
                          {globalEntryMode === "combined" ? (
                            <label className="sgpa-internal-bar input-mode">
                              <span>Internal Marks</span>
                              <div className="sgpa-inline-input">
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  placeholder="e.g. 53.5"
                                  aria-label={`Combined internal marks for ${sub.code || sub.name}`}
                                  value={sub.combinedInternals || ""}
                                  onChange={(e) => handleMarkChange(sub.id, "combinedInternals", e.target.value, internalScaleMax)}
                                />
                                <span>/ {internalScaleMax}</span>
                              </div>
                              {combSum !== null && <em className="sgpa-sum-tag">= {Math.min(internalScaleMax, combSum)}</em>}
                            </label>
                          ) : (
                            <>
                              <div className="sgpa-inputs-2">
                                <label className="sgpa-input-box">
                                  <span>MSE <em>/{mseMax} → {effW.mse}</em></span>
                                  <input
                                    type="text"
                                    inputMode="decimal"
                                    placeholder={`0–${mseMax}`}
                                    aria-label={`MSE marks for ${sub.code || sub.name}`}
                                    value={sub.mse || ""}
                                    onChange={(e) => handleMarkChange(sub.id, "mse", e.target.value, mseMax)}
                                  />
                                  {mseSum !== null && <em className="sgpa-sum-tag">= {Math.min(mseMax, mseSum)}</em>}
                                </label>
                                <label className="sgpa-input-box">
                                  <span>CIA <em>/{ciaMax} → {effW.internals}</em></span>
                                  <input
                                    type="text"
                                    inputMode="decimal"
                                    placeholder={`0–${ciaMax} (e.g. 9+8+7)`}
                                    aria-label={`CIA marks for ${sub.code || sub.name}`}
                                    value={sub.internals || ""}
                                    onChange={(e) => handleMarkChange(sub.id, "internals", e.target.value, ciaMax)}
                                  />
                                  {ciaSum !== null && <em className="sgpa-sum-tag">= {Math.min(ciaMax, ciaSum)}</em>}
                                </label>
                              </div>
                              <div className="sgpa-internal-bar">
                                <span>Internal Marks</span>
                                <strong>{comp?.fixedContrib ? round2(comp.fixedContrib) : 0} <small>/ {internalScaleMax}</small></strong>
                              </div>
                            </>
                          )}

                          {/* Target Grade Dropdown (exact match to screenshot) */}
                          <label className="sgpa-target-wrap">
                            <span>Target Grade</span>
                            <select
                              value={targetGrade}
                              aria-label={`Target grade for ${sub.code || sub.name}`}
                              onChange={(e) => updateSubject(sub.id, { targetGrade: e.target.value })}
                            >
                              {TARGET_GRADE_BANDS.map((band) => (
                                <option key={band.grade} value={band.grade}>
                                  {band.grade} — {band.points} grade points (≥ {band.min} marks)
                                </option>
                              ))}
                            </select>
                          </label>

                          {/* Prediction Boxes (shown once internals are entered) */}
                          {plan ? (
                            <>
                              <div className="sgpa-kpi-row">
                                <div className="sgpa-kpi">
                                  <span>Scaled down</span>
                                  <strong>{plan.seeNeededScaled}<small>/{plan.seeScale}</small></strong>
                                </div>
                                <div className="sgpa-kpi">
                                  <span>Target Marks</span>
                                  <strong>{plan.seeActual}<small>/{plan.seeMax}</small></strong>
                                </div>
                                <div className="sgpa-kpi highlight">
                                  <span>Per Module</span>
                                  <strong>{plan.perModule}<small>/{plan.marksPerModule}</small></strong>
                                </div>
                              </div>

                              <div className={`sgpa-min-bar ${plan.alreadySecured ? "ok" : plan.reachable ? "info" : "warn"}`}>
                                {plan.alreadySecured ? (
                                  <>
                                    <span>{plan.grade} Already Secured!</span>
                                    <strong>{plan.internalContrib.toFixed(1)}/{plan.internalMax}</strong>
                                  </>
                                ) : !plan.reachable ? (
                                  <>
                                    <span>{plan.grade} Unreachable even with {seeMax}/{seeMax}</span>
                                    <strong>Pick lower</strong>
                                  </>
                                ) : (
                                  <>
                                    <span>Min. Modules to Study</span>
                                    <strong>{plan.minModules} of {plan.modules}</strong>
                                  </>
                                )}
                              </div>

                              <div className="sgpa-mod-grid">
                                {plan.moduleList.map((m) => (
                                  <div
                                    key={m.label}
                                    className={`sgpa-mod ${m.isMsePrep && m.required ? "mse" : m.required ? "req" : "skip"}`}
                                  >
                                    <strong>{m.label}</strong>
                                    <span>{plan.alreadySecured ? 0 : plan.perModule}/{plan.marksPerModule}</span>
                                    {m.isMsePrep && m.required && <small>MSE prep</small>}
                                    {m.skipped && <small>skip</small>}
                                  </div>
                                ))}
                              </div>

                              {gradeLadder.length > 0 && (
                                <div className="sgpa-ladder">
                                  <span className="sgpa-ladder-lbl">SEE /80 needed:</span>
                                  {gradeLadder.map((g) => (
                                    <button
                                      key={g.grade}
                                      type="button"
                                      className={g.grade === targetGrade ? "active" : ""}
                                      onClick={() => updateSubject(sub.id, { targetGrade: g.grade })}
                                    >
                                      {g.grade}: {g.secured ? "0" : g.needed}
                                    </button>
                                  ))}
                                </div>
                              )}
                            </>
                          ) : (
                            <p className="sgpa-card-hint">
                              Enter your {globalEntryMode === "combined" ? "Combined /60" : "MSE & CIA"} marks above to predict the SEE score &amp; modules needed for <strong>{targetGrade}</strong>.
                            </p>
                          )}
                        </>
                      ) : (
                        /* Internal-only Course */
                        <div className="sgpa-internal-only-row">
                          <label className="sgpa-internal-bar input-mode">
                            <span>Internal Marks</span>
                            <div className="sgpa-inline-input">
                              <input
                                type="text"
                                inputMode="decimal"
                                placeholder={`0–${marksMax}`}
                                aria-label={`Marks for ${sub.code || sub.name}`}
                                value={sub.marks || ""}
                                onChange={(e) => handleMarkChange(sub.id, "marks", e.target.value, marksMax)}
                              />
                              <span>/ {marksMax}</span>
                            </div>
                          </label>
                          {outcome?.hasScore && (
                            <p className="sgpa-card-hint">
                              Scaled score: <strong>{outcome.percentage.toFixed(1)}%</strong> → Grade <strong>{outcome.grade} ({outcome.gradePoint})</strong>
                            </p>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </>
        ) : (
          /* Clean CGPA Calculator + Target Planner */
          <div className="sgpa-cgpa-wrap">
            <section className="sgpa-controls-card">
              <h2 className="sgpa-section-title">CGPA Target Planner</h2>
              <p className="sgpa-section-sub">See what SGPA you need in your upcoming semester to hit your target CGPA.</p>
              <div className="sgpa-controls-row">
                <label className="sgpa-field">
                  <span>Current CGPA</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="e.g. 8.2"
                    value={planner.currentCgpa}
                    onChange={(e) => setState((p) => ({ ...p, planner: { ...p.planner, currentCgpa: e.target.value } }))}
                  />
                </label>
                <label className="sgpa-field">
                  <span>Target CGPA</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="e.g. 8.5"
                    value={planner.targetCgpa}
                    onChange={(e) => setState((p) => ({ ...p, planner: { ...p.planner, targetCgpa: e.target.value } }))}
                  />
                </label>
                <label className="sgpa-field">
                  <span>Upcoming Semester</span>
                  <select
                    value={planner.semester}
                    onChange={(e) => setState((p) => ({ ...p, planner: { ...p.planner, semester: e.target.value } }))}
                  >
                    {SEMESTER_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </label>
              </div>
              {plannerResult && (
                <div className={`sgpa-min-bar ${plannerResult.achievable ? "ok" : "warn"}`}>
                  {plannerResult.alreadyMet ? (
                    <><span>Target already met!</span><strong>{plannerResult.targetCgpa.toFixed(2)}</strong></>
                  ) : plannerResult.achievable ? (
                    <>
                      <span>Required SGPA in Sem {plannerResult.semester}</span>
                      <strong>{plannerResult.requiredSgpa.toFixed(2)} / 10 (max CGPA {plannerResult.maxPossibleCgpa.toFixed(2)})</strong>
                    </>
                  ) : (
                    <>
                      <span>Unreachable this semester (need {plannerResult.requiredSgpa.toFixed(2)})</span>
                      <strong>Max CGPA: {plannerResult.maxPossibleCgpa.toFixed(2)}</strong>
                    </>
                  )}
                </div>
              )}
            </section>

            <section className="sgpa-controls-card">
              <div className="sgpa-cgpa-head">
                <div>
                  <h2 className="sgpa-section-title">Completed Semesters</h2>
                  <p className="sgpa-section-sub">
                    CGPA: <strong>{cgpaResult.hasAnyScore ? cgpaResult.cgpa.toFixed(2) : "—"}</strong>
                    {cgpaResult.equivalentPct !== null ? ` · ${cgpaResult.equivalentPct.toFixed(1)}%` : ""}
                    {` · ${cgpaResult.totalCredits} credits`}
                  </p>
                </div>
                <button type="button" className="sgpa-btn-primary" onClick={addSemesterRow}>
                  <Plus size={14} /> Add Semester
                </button>
              </div>

              <div className="sgpa-sem-list">
                {completedSemesters.map((row) => (
                  <div key={row.id} className="sgpa-sem-row">
                    <input
                      value={row.label}
                      placeholder="Semester"
                      onChange={(e) => updateSemesterRow(row.id, { label: e.target.value })}
                    />
                    <input
                      type="number"
                      min="1"
                      max="40"
                      placeholder="Credits"
                      value={row.credits}
                      onChange={(e) => updateSemesterRow(row.id, { credits: e.target.value })}
                    />
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      max="10"
                      placeholder="SGPA"
                      value={row.sgpa}
                      onChange={(e) => updateSemesterRow(row.id, { sgpa: e.target.value })}
                    />
                    <button
                      type="button"
                      className="sgpa-icon-del"
                      title="Remove semester"
                      onClick={() => removeSemesterRow(row.id)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
