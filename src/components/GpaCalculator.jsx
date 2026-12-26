import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Award,
  BookOpen,
  Check,
  ChevronDown,
  Download,
  ExternalLink,
  GraduationCap,
  Info,
  Lock,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Target,
  Trash2,
  TrendingUp,
  Unlock,
  Upload,
  Users,
  X,
} from "lucide-react";
import {
  BRANCH_OPTIONS,
  CYCLE_OPTIONS,
  DEFAULT_COMPLETED_SEMESTERS,
  DEFAULT_COMPONENT_MAX,
  DEFAULT_SELECTION,
  DSU_GRADE_SCALE,
  EXCLUDED_STATUS_OPTIONS,
  GPA_STORAGE_KEY,
  REPO_ISSUES_URL,
  SEMESTER_OPTIONS,
  WEIGHTAGE_PRESETS,
  cloneCurriculumSubjects,
  getCurriculumKey,
  getSeededCurriculum,
  getSeededShortcuts,
  getYearForSemester,
  isCycleSemester,
  isSelectionComplete,
} from "../data/gpaCurriculum";
import {
  calculateCGPA,
  calculateRequiredSemesterSGPA,
  calculateSGPA,
  clamp,
  computeFieldGradeTicks,
  computeModulesToStudy,
  getActiveWeightage,
  getNormalizedWeights,
  getSubjectWeightImpact,
  getSubjectWeightage,
  isFilled,
  isValidMarkExpression,
  parseMarkExpression,
  round2,
  solveTargetSGPA,
} from "../lib/gpaCalculations";
import "./GpaCalculator.css";

const GRADE_RING_COLORS = {
  o:  { stroke: "#10b981", bg: "rgba(16, 185, 129, 0.14)", text: "#047857", darkText: "#34d399" },
  ap: { stroke: "#22c55e", bg: "rgba(34, 197, 94, 0.14)",  text: "#15803d", darkText: "#4ade80" },
  a:  { stroke: "#52525b", bg: "rgba(82, 82, 91, 0.12)",   text: "#27272a", darkText: "#e4e4e7" },
  bp: { stroke: "#71717a", bg: "rgba(113, 113, 122, 0.14)",text: "#3f3f46", darkText: "#d4d4d8" },
  b:  { stroke: "#d97706", bg: "rgba(217, 119, 6, 0.14)",  text: "#b45309", darkText: "#fbbf24" },
  c:  { stroke: "#ea580c", bg: "rgba(234, 88, 12, 0.14)",  text: "#c2410c", darkText: "#fb923c" },
  p:  { stroke: "#71717a", bg: "rgba(113, 113, 122, 0.16)",text: "#3f3f46", darkText: "#d4d4d8" },
  f:  { stroke: "#dc2626", bg: "rgba(220, 38, 38, 0.14)",  text: "#b91c1c", darkText: "#f87171" },
};

const TARGET_STRATEGIES = [
  { id: "strength",  label: "Strength",  desc: "Pushes strongest MSE+INT subjects first (40% SEE floor)." },
  { id: "balanced",  label: "Balanced",  desc: "Keeps SEE% even across unlocked exams (40% floor)." },
  { id: "min-marks", label: "Min Marks", desc: "Strictly minimizes total raw SEE marks." },
];

const TARGET_GRADE_BANDS = DSU_GRADE_SCALE.filter((g) => g.min > 0);

function createDefaultState() {
  return {
    version: 6,
    mode: "sgpa",
    selection: { ...DEFAULT_SELECTION },
    weightagePreset: "course-default",
    customWeights: { mse: 25, internals: 35, see: 40 },
    subjectsByKey: {},
    completedSemesters: [...DEFAULT_COMPLETED_SEMESTERS],
    includeLiveSemester: true,
    targetEnabled: false,
    targetSgpa: 9.0,
    targetStrategy: "strength",
    planner: {
      semester: "3",
      currentCgpa: "",
      targetCgpa: "8.5",
    },
  };
}

function normalizeImportedState(parsed) {
  if (!parsed || typeof parsed !== "object") return null;
  const payload = parsed.data && typeof parsed.data === "object" ? parsed.data : parsed;
  if (
    !payload ||
    typeof payload !== "object" ||
    (payload.subjectsByKey !== undefined && (typeof payload.subjectsByKey !== "object" || Array.isArray(payload.subjectsByKey)))
  ) {
    return null;
  }

  return {
    version: 6,
    mode: payload.mode === "cgpa" ? "cgpa" : "sgpa",
    selection: {
      branch: typeof payload.selection?.branch === "string" ? payload.selection.branch : "",
      year: typeof payload.selection?.year === "string" ? payload.selection.year : "",
      semester: typeof payload.selection?.semester === "string" ? payload.selection.semester : "",
      cycle: typeof payload.selection?.cycle === "string" ? payload.selection.cycle : "",
    },
    weightagePreset: WEIGHTAGE_PRESETS.some((p) => p.id === payload.weightagePreset)
      ? payload.weightagePreset
      : "course-default",
    customWeights: {
      mse: Number.isFinite(Number(payload.customWeights?.mse)) ? Number(payload.customWeights.mse) : 25,
      internals: Number.isFinite(Number(payload.customWeights?.internals)) ? Number(payload.customWeights.internals) : 35,
      see: Number.isFinite(Number(payload.customWeights?.see)) ? Number(payload.customWeights.see) : 40,
    },
    subjectsByKey:
      payload.subjectsByKey && typeof payload.subjectsByKey === "object"
        ? payload.subjectsByKey
        : {},
    completedSemesters: Array.isArray(payload.completedSemesters) ? payload.completedSemesters : [],
    includeLiveSemester: payload.includeLiveSemester !== false,
    targetEnabled: Boolean(payload.targetEnabled),
    targetSgpa: clamp(payload.targetSgpa ?? 9.0, 0, 10),
    targetStrategy: TARGET_STRATEGIES.some((s) => s.id === payload.targetStrategy)
      ? payload.targetStrategy
      : "strength",
    planner: {
      semester: typeof payload.planner?.semester === "string" ? payload.planner.semester : "3",
      currentCgpa: typeof payload.planner?.currentCgpa === "string" ? payload.planner.currentCgpa : "",
      targetCgpa: typeof payload.planner?.targetCgpa === "string" ? payload.planner.targetCgpa : "8.5",
    },
  };
}

function loadInitialState() {
  const fallback = createDefaultState();
  try {
    const raw = localStorage.getItem(GPA_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || parsed.version !== 6) return fallback;
    return normalizeImportedState(parsed) || fallback;
  } catch {
    return fallback;
  }
}

function prefersReducedMotion() {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function useAnimatedNumber(target, duration = 320) {
  const safeTarget = target === null || target === undefined ? 0 : Number(target);
  const [display, setDisplay] = useState(safeTarget);
  const currentRef = useRef(safeTarget);

  useEffect(() => {
    if (prefersReducedMotion() || Math.abs(safeTarget - currentRef.current) < 0.001) {
      currentRef.current = safeTarget;
      const id = window.requestAnimationFrame(() => setDisplay(safeTarget));
      return () => window.cancelAnimationFrame(id);
    }

    const from = currentRef.current;
    const diff = safeTarget - from;
    const start = performance.now();
    let rafId = null;

    const tick = (now) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = t === 1 ? 1 : 1 - Math.pow(2, -10 * t);
      const next = from + diff * eased;
      currentRef.current = next;
      setDisplay(next);
      if (t < 1) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        currentRef.current = safeTarget;
        setDisplay(safeTarget);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [safeTarget, duration]);

  return display;
}

function getTierColor(gpa) {
  if (gpa === null) return "var(--gpa-ring-idle)";
  if (gpa >= 9.0) return "var(--att-green)";
  if (gpa >= 8.0) return "var(--att-green)";
  if (gpa >= 7.0) return "var(--ink)";
  if (gpa >= 5.5) return "var(--att-yellow)";
  return "var(--att-red)";
}

function syncSubjectsWithTarget(subjectList, targetVal, weightage, strategy, enabled) {
  if (!enabled) return subjectList;
  const solved = solveTargetSGPA(subjectList, targetVal, weightage, { strategy });
  if (solved.status !== "reachable" && solved.status !== "unreachable") {
    return subjectList;
  }
  return subjectList.map((sub) => {
    const alloc = solved.allocations[sub.id];
    if (!alloc || alloc.locked || !sub.hasSEE) return sub;
    return { ...sub, inputMode: "components", seePredicted: String(alloc.requiredSee) };
  });
}

function MainRadialGauge({ value, label, milestone }) {
  const hasValue = value !== null && value !== undefined;
  const animated = useAnimatedNumber(hasValue ? value : 0, 340);
  const pct = hasValue ? clamp(animated / 10, 0, 1) : 0;
  const radius = 68;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - pct);
  const strokeColor = getTierColor(hasValue ? value : null);

  return (
    <div
      className={hasValue ? "gpa-main-gauge active" : "gpa-main-gauge empty"}
      role="img"
      aria-label={hasValue ? `${label} ${value.toFixed(2)} out of 10` : `${label} not calculated yet`}
    >
      <svg className="gpa-gauge-svg" viewBox="0 0 168 168">
        <circle className="gpa-main-track" cx="84" cy="84" r={radius} />
        <circle
          className="gpa-main-arc"
          cx="84"
          cy="84"
          r={radius}
          style={{
            stroke: strokeColor,
            strokeDasharray: circumference,
            strokeDashoffset: dashOffset,
          }}
        />
      </svg>
      <div className="gpa-main-center">
        <span className={hasValue ? "gpa-main-value" : "gpa-main-value idle"}>
          {hasValue ? animated.toFixed(2) : "0.00"}
        </span>
        <span className="gpa-main-label">{label}</span>
        {hasValue && milestone ? (
          <span className="gpa-main-milestone" style={{ color: strokeColor }}>
            {milestone.reachedMax ? "Perfect 10" : `+${milestone.delta.toFixed(2)} → ${milestone.target.toFixed(1)}`}
          </span>
        ) : (
          <span className="gpa-main-milestone idle">Add marks to start</span>
        )}
      </div>
    </div>
  );
}

function SubjectGradeRing({ outcome }) {
  const radius = 19;
  const circumference = 2 * Math.PI * radius;

  if (outcome.excluded) {
    return (
      <div className="gpa-ring-badge excluded" title="Excluded from SGPA">
        <svg viewBox="0 0 46 46" aria-hidden="true">
          <circle className="gpa-ring-track" cx="23" cy="23" r={radius} />
        </svg>
        <span className="gpa-ring-letter">{outcome.excludedLabel || "AUD"}</span>
      </div>
    );
  }

  if (!outcome.hasScore) {
    return (
      <div className="gpa-ring-badge empty" title="Not scored yet">
        <svg viewBox="0 0 46 46" aria-hidden="true">
          <circle className="gpa-ring-track idle" cx="23" cy="23" r={radius} />
        </svg>
        <span className="gpa-ring-dot" />
      </div>
    );
  }

  const palette = GRADE_RING_COLORS[outcome.colorKey] || GRADE_RING_COLORS.a;
  const ratio = outcome.percentage !== null
    ? clamp(outcome.percentage / 100, 0, 1)
    : clamp((outcome.gradePoint ?? 0) / 10, 0, 1);
  const dashOffset = circumference * (1 - ratio);

  return (
    <div
      className="gpa-ring-badge scored"
      style={{
        "--ring-bg": palette.bg,
        "--ring-fg": palette.text,
        "--ring-fg-dark": palette.darkText,
      }}
      title={`${outcome.gradeLabel} (${outcome.gradePoint} pts)${outcome.percentage !== null ? ` · ${outcome.percentage.toFixed(1)}%` : ""}`}
    >
      <svg viewBox="0 0 46 46" aria-hidden="true">
        <circle className="gpa-ring-track" cx="23" cy="23" r={radius} />
        <circle
          className="gpa-ring-arc"
          cx="23"
          cy="23"
          r={radius}
          style={{
            stroke: palette.stroke,
            strokeDasharray: circumference,
            strokeDashoffset: dashOffset,
          }}
        />
      </svg>
      <span className="gpa-ring-letter">{outcome.grade}</span>
      <span className="gpa-ring-pts" style={{ background: palette.stroke }}>
        {outcome.gradePoint}
      </span>
    </div>
  );
}

function DynamicGradeSlider({ label, weightLabel, value, max, step, ticks, targetMarker, onChange }) {
  const parsedVal = parseMarkExpression(value);
  const safeVal = parsedVal !== null ? clamp(parsedVal, 0, max) : 0;
  const fillPct = clamp((safeVal / max) * 100, 0, 100);
  const isExpr = typeof value === "string" && value.includes("+") && parsedVal !== null;

  const labeledTicks = [];
  for (const tick of ticks) {
    const tooClose = labeledTicks.some((t) => Math.abs(t.pct - tick.pct) < 11);
    if (!tooClose) labeledTicks.push(tick);
  }
  const labeledSet = new Set(labeledTicks.map((t) => t.grade));

  return (
    <div className="gpa-dyn-slider">
      <div className="gpa-slider-head">
        <span>
          {label}
          {weightLabel ? ` · ${weightLabel}` : ""}
        </span>
        <strong>
          {parsedVal !== null ? round2(parsedVal) : 0} / {max}
          {isExpr ? ` (sum)` : ""}
        </strong>
      </div>

      <div className="gpa-range-wrap">
        <input
          type="range"
          className="gpa-range"
          min="0"
          max={max}
          step={step}
          aria-label={`${label} slider`}
          value={safeVal}
          style={{ "--fill": `${fillPct}%` }}
          onChange={(e) => onChange(e.target.value)}
        />

        {ticks.map((tick) => {
          const palette = GRADE_RING_COLORS[tick.colorKey] || GRADE_RING_COLORS.a;
          return (
            <span
              key={tick.grade}
              className="gpa-grade-tick"
              style={{ left: `${tick.pct}%`, background: palette.stroke }}
              title={`${tick.grade} starts at ${tick.value}/${tick.max}`}
            />
          );
        })}

        {targetMarker !== null && targetMarker !== undefined && (
          <span
            className="gpa-range-target"
            style={{ left: `${clamp(targetMarker, 0, 100)}%` }}
            title="Target SGPA mark"
          />
        )}
      </div>

      {ticks.length > 0 && (
        <div className="gpa-tick-labels" aria-hidden="true">
          {ticks.map((tick) => {
            if (!labeledSet.has(tick.grade)) return null;
            const palette = GRADE_RING_COLORS[tick.colorKey] || GRADE_RING_COLORS.a;
            const reached = safeVal + 1e-6 >= tick.value;
            return (
              <span
                key={`lbl-${tick.grade}`}
                className={reached ? "gpa-tick-lbl reached" : "gpa-tick-lbl"}
                style={{ left: `${clamp(tick.pct, 4, 96)}%`, color: reached ? palette.stroke : undefined }}
              >
                {tick.grade} <em>{tick.value}</em>
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

function SemesterTrendChart({ rows }) {
  if (!rows || rows.length === 0) return null;
  const width = 560;
  const height = 160;
  const padX = 36;
  const padTop = 28;
  const padBottom = 32;
  const innerW = width - padX * 2;
  const innerH = height - padTop - padBottom;
  const minVal = Math.max(0, Math.min(5, ...rows.map((r) => Math.floor(r.sgpa) - 1)));
  const span = Math.max(1, 10 - minVal);

  const points = rows.map((r, i) => {
    const x = rows.length === 1 ? padX + innerW / 2 : padX + (i / (rows.length - 1)) * innerW;
    const y = padTop + (1 - (clamp(r.sgpa, minVal, 10) - minVal) / span) * innerH;
    return { ...r, x, y };
  });

  const linePath = points.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
  const barWidth = Math.min(34, Math.max(14, innerW / Math.max(rows.length * 2.2, 4)));

  return (
    <div className="gpa-trend-wrap">
      <div className="gpa-trend-head">
        <span><TrendingUp size={14} /> Semester Trend</span>
        <small>{rows.length} {rows.length === 1 ? "semester" : "semesters"}</small>
      </div>
      <svg className="gpa-trend-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Semester SGPA trend chart">
        {[5, 7.5, 10].filter((t) => t >= minVal).map((tick) => {
          const y = padTop + (1 - (tick - minVal) / span) * innerH;
          return (
            <g key={tick}>
              <line className="gpa-trend-grid" x1={padX} x2={width - padX} y1={y} y2={y} />
              <text className="gpa-trend-axis" x={padX - 8} y={y + 4} textAnchor="end">{tick}</text>
            </g>
          );
        })}
        {points.map((p) => (
          <rect
            key={`bar-${p.id}`}
            className={p.isLive ? "gpa-trend-bar live" : "gpa-trend-bar"}
            x={p.x - barWidth / 2}
            y={p.y}
            width={barWidth}
            height={Math.max(2, padTop + innerH - p.y)}
            rx="6"
          />
        ))}
        {points.length > 1 && <path className="gpa-trend-line" d={linePath} fill="none" />}
        {points.map((p) => (
          <g key={`pt-${p.id}`}>
            <title>{`${p.label}: SGPA ${p.sgpa.toFixed(2)} (${p.credits} cr)`}</title>
            <circle
              className={p.isLive ? "gpa-trend-dot live" : "gpa-trend-dot"}
              cx={p.x}
              cy={p.y}
              r={p.isLive ? 5.5 : 4.5}
            />
            <text className="gpa-trend-val" x={p.x} y={p.y - 10} textAnchor="middle">
              {p.sgpa.toFixed(2)}
            </text>
            <text className="gpa-trend-lbl" x={p.x} y={height - 10} textAnchor="middle">
              {p.label.length > 12 ? `${p.label.slice(0, 11)}…` : p.label}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}

function parseSuggestedCourses(rawText) {
  const lines = String(rawText || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const parsed = [];
  lines.forEach((line, idx) => {
    const parts = line.split(/[|,]/).map((p) => p.trim());
    const name = parts[0];
    if (!name) return;
    const creditsNum = Number(parts[1]);
    const credits = Number.isFinite(creditsNum) && creditsNum > 0 && creditsNum <= 12 ? creditsNum : 3;
    const flag = (parts[2] || "").toLowerCase();
    const hasSEE = flag ? !["no", "false", "internal", "internal-only", "0"].includes(flag) : true;
    const maxNum = Number(parts[3]);
    const maxMarks = Number.isFinite(maxNum) && maxNum > 0 ? maxNum : hasSEE ? 80 : 100;
    parsed.push({
      id: `contrib_${Date.now()}_${idx}`,
      code: "",
      name,
      credits,
      hasSEE,
      inputMode: hasSEE ? "components" : "marks",
      internalEntryMode: "separate",
      marks: "",
      maxMarks,
      gradePoint: "",
      mse: "",
      mseMax: DEFAULT_COMPONENT_MAX.mseMax,
      mseScale: DEFAULT_COMPONENT_MAX.mseScale,
      internals: "",
      internalsMax: DEFAULT_COMPONENT_MAX.internalsMax,
      internalsScale: DEFAULT_COMPONENT_MAX.internalsScale,
      combinedInternals: "",
      seePredicted: "",
      seeMax: DEFAULT_COMPONENT_MAX.seeMax,
      seeScale: DEFAULT_COMPONENT_MAX.seeScale,
      modules: DEFAULT_COMPONENT_MAX.modules,
      marksPerModule: DEFAULT_COMPONENT_MAX.marksPerModule,
      targetGrade: "",
      isAudit: false,
      excludedGrade: "",
      seeLocked: false,
    });
  });
  return parsed;
}

export default function GpaCalculator() {
  const [state, setState] = useState(loadInitialState);
  const [targetInput, setTargetInput] = useState(() => String(loadInitialState().targetSgpa ?? "9"));
  const [pickerOpen, setPickerOpen] = useState(false);
  const [expandedCard, setExpandedCard] = useState(null);
  const [optionsModalId, setOptionsModalId] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showRules, setShowRules] = useState(false);
  const [rowDeltas, setRowDeltas] = useState({});
  const [pulsedRows, setPulsedRows] = useState({});
  const [hoveredRowId, setHoveredRowId] = useState(null);
  const [toast, setToast] = useState(null);
  const [highlightedId, setHighlightedId] = useState(null);

  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newCourse, setNewCourse] = useState({ name: "", code: "", credits: "3", hasSEE: true, maxMarks: "100" });
  const [newCourseError, setNewCourseError] = useState("");

  const [suggestOpen, setSuggestOpen] = useState(false);
  const [suggestText, setSuggestText] = useState("");
  const [suggestError, setSuggestError] = useState("");

  const [newSem, setNewSem] = useState({ label: "Semester 1", credits: "20", sgpa: "" });
  const [semError, setSemError] = useState("");

  const toastTimeoutRef = useRef(null);
  const pulseTimersRef = useRef({});
  const deltaTimersRef = useRef({});
  const prevGradesRef = useRef({});
  const prevSgpaRef = useRef(null);
  const rowRefs = useRef({});
  const addNameRef = useRef(null);
  const importInputRef = useRef(null);
  const targetInputRef = useRef(null);

  const {
    mode,
    selection,
    weightagePreset,
    customWeights,
    subjectsByKey,
    completedSemesters,
    includeLiveSemester,
    targetEnabled,
    targetSgpa,
    targetStrategy,
    planner,
  } = state;

  const isCycleSem = isCycleSemester(selection.semester);
  const selectionReady = isSelectionComplete(selection);
  const currentKey = useMemo(() => getCurriculumKey(selection), [selection]);
  const subjects = useMemo(() => {
    if (!selectionReady) return [];
    return subjectsByKey[currentKey] ?? cloneCurriculumSubjects(selection) ?? [];
  }, [selectionReady, subjectsByKey, currentKey, selection]);

  const hasSeed = Boolean(getSeededCurriculum(selection));
  const shortcuts = useMemo(() => getSeededShortcuts(), []);

  const groupedShortcuts = useMemo(() => {
    const sem1 = shortcuts.filter((s) => s.selection.semester === "1");
    const sem3 = shortcuts.filter((s) => s.selection.semester === "3");
    const sem5 = shortcuts.filter((s) => s.selection.semester === "5");
    return [
      { label: "Semester 1 (Cycles)", items: sem1 },
      { label: "Semester 3 (Branches)", items: sem3 },
      { label: "Semester 5 (Branches)", items: sem5 },
    ].filter((g) => g.items.length > 0);
  }, [shortcuts]);

  const showToast = useCallback((message) => {
    setToast(message);
    if (toastTimeoutRef.current) window.clearTimeout(toastTimeoutRef.current);
    toastTimeoutRef.current = window.setTimeout(() => setToast(null), 2300);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(GPA_STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage errors
    }
  }, [state]);

  useEffect(() => {
    if (addModalOpen) {
      const id = window.requestAnimationFrame(() => addNameRef.current?.focus());
      return () => window.cancelAnimationFrame(id);
    }
  }, [addModalOpen]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        setOptionsModalId(null);
        setConfirmDelete(false);
        setAddModalOpen(false);
        setSuggestOpen(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    const pulseTimers = pulseTimersRef.current;
    const deltaTimers = deltaTimersRef.current;
    return () => {
      if (toastTimeoutRef.current) window.clearTimeout(toastTimeoutRef.current);
      Object.values(pulseTimers).forEach((t) => window.clearTimeout(t));
      Object.values(deltaTimers).forEach((t) => window.clearTimeout(t));
    };
  }, []);

  const weightage = useMemo(
    () => getActiveWeightage(weightagePreset, customWeights),
    [weightagePreset, customWeights]
  );
  const normalizedWeights = useMemo(() => getNormalizedWeights(weightage), [weightage]);

  const sgpaResult = useMemo(() => calculateSGPA(subjects, weightage), [subjects, weightage]);

  const activeSemLabel = useMemo(() => {
    const semOpt = SEMESTER_OPTIONS.find((s) => s.value === selection.semester);
    return semOpt ? `${semOpt.label} (Live)` : "Current Sem (Live)";
  }, [selection.semester]);

  const cgpaResult = useMemo(
    () =>
      calculateCGPA(
        completedSemesters,
        includeLiveSemester && sgpaResult.hasAnyScore
          ? { label: activeSemLabel, credits: sgpaResult.totalCredits, sgpa: sgpaResult.sgpa }
          : null
      ),
    [completedSemesters, includeLiveSemester, activeSemLabel, sgpaResult.hasAnyScore, sgpaResult.totalCredits, sgpaResult.sgpa]
  );

  const targetResult = useMemo(
    () =>
      targetEnabled && selectionReady
        ? solveTargetSGPA(subjects, targetSgpa, weightage, { strategy: targetStrategy })
        : null,
    [targetEnabled, selectionReady, subjects, targetSgpa, weightage, targetStrategy]
  );

  const plannerResult = useMemo(
    () =>
      calculateRequiredSemesterSGPA({
        currentCgpa: planner?.currentCgpa,
        targetCgpa: planner?.targetCgpa,
        semester: planner?.semester,
      }),
    [planner]
  );

  const activeEquiv = mode === "sgpa" ? sgpaResult.equivalentPct : cgpaResult.equivalentPct;

  const sessionLabel = useMemo(() => {
    if (!selectionReady) return "Select semester";
    const s = SEMESTER_OPTIONS.find((o) => o.value === selection.semester)?.label || `Sem ${selection.semester}`;
    if (isCycleSemester(selection.semester)) {
      const c = CYCLE_OPTIONS.find((o) => o.value === selection.cycle)?.label || selection.cycle;
      return `${s} · ${c} Cycle`;
    }
    const b = BRANCH_OPTIONS.find((o) => o.value === selection.branch)?.shortLabel || selection.branch;
    return `${b} · ${s}`;
  }, [selection, selectionReady]);

  const fullSelectionLabel = useMemo(() => {
    if (!selectionReady) return "Custom semester";
    const s = SEMESTER_OPTIONS.find((o) => o.value === selection.semester)?.label || `Sem ${selection.semester}`;
    if (isCycleSemester(selection.semester)) {
      const c = CYCLE_OPTIONS.find((o) => o.value === selection.cycle)?.label || selection.cycle;
      return `${s} · ${c} Cycle`;
    }
    const b = BRANCH_OPTIONS.find((o) => o.value === selection.branch)?.label || selection.branch;
    return `${b} · ${s}`;
  }, [selection, selectionReady]);

  useEffect(() => {
    prevSgpaRef.current = sgpaResult.sgpa;
    const map = {};
    for (const [id, out] of Object.entries(sgpaResult.outcomes)) {
      map[id] = out.grade;
    }
    prevGradesRef.current = map;
  }, [sgpaResult]);

  const registerRowFeedback = useCallback(
    (nextSubjects, changedId, nextWeightage = weightage) => {
      const prevSgpa = prevSgpaRef.current;
      const nextCalc = calculateSGPA(nextSubjects, nextWeightage);
      const sgpaDelta =
        prevSgpa !== null && nextCalc.sgpa !== null ? round2(nextCalc.sgpa - prevSgpa) : null;
      prevSgpaRef.current = nextCalc.sgpa;

      const changedIds = changedId ? [changedId] : nextSubjects.map((s) => s.id);
      const flipped = [];

      for (const id of changedIds) {
        const nextGrade = nextCalc.outcomes[id]?.grade;
        const prevGrade = prevGradesRef.current[id];
        if (nextGrade && prevGrade && prevGrade !== nextGrade) {
          flipped.push({ id, label: `${prevGrade} → ${nextGrade}` });
        }
        prevGradesRef.current[id] = nextGrade || null;
      }

      if (changedId && sgpaDelta !== null && Math.abs(sgpaDelta) >= 0.01) {
        setRowDeltas((curr) => ({ ...curr, [changedId]: sgpaDelta }));
        if (deltaTimersRef.current[changedId]) window.clearTimeout(deltaTimersRef.current[changedId]);
        deltaTimersRef.current[changedId] = window.setTimeout(() => {
          setRowDeltas((curr) => {
            const copy = { ...curr };
            delete copy[changedId];
            return copy;
          });
        }, 1800);
      }

      if (flipped.length > 0) {
        setPulsedRows((curr) => {
          const next = { ...curr };
          for (const item of flipped) next[item.id] = item.label;
          return next;
        });
        for (const item of flipped) {
          if (pulseTimersRef.current[item.id]) window.clearTimeout(pulseTimersRef.current[item.id]);
          pulseTimersRef.current[item.id] = window.setTimeout(() => {
            setPulsedRows((curr) => {
              const copy = { ...curr };
              delete copy[item.id];
              return copy;
            });
          }, 800);
        }
      }
    },
    [weightage]
  );

  const commitSubjects = useCallback(
    (nextList, changedId = null, nextTarget = targetSgpa, nextStrategy = targetStrategy, nextEnabled = targetEnabled, nextWeightage = weightage) => {
      if (!selectionReady) return;
      const synced = syncSubjectsWithTarget(nextList, nextTarget, nextWeightage, nextStrategy, nextEnabled);
      setState((prev) => ({
        ...prev,
        targetSgpa: nextTarget,
        targetStrategy: nextStrategy,
        targetEnabled: nextEnabled,
        subjectsByKey: {
          ...prev.subjectsByKey,
          [currentKey]: synced,
        },
      }));
      registerRowFeedback(synced, changedId, nextWeightage);
    },
    [selectionReady, currentKey, targetSgpa, targetStrategy, targetEnabled, weightage, registerRowFeedback]
  );

  const handleSelectionChange = (field, value) => {
    const nextSel = { ...selection, [field]: value };
    if (field === "semester") {
      nextSel.year = getYearForSemester(value);
      if (isCycleSemester(value)) {
        if (nextSel.cycle !== "chemistry" && nextSel.cycle !== "physics") nextSel.cycle = "";
      } else {
        nextSel.cycle = "regular";
      }
    }
    setExpandedCard(null);
    setOptionsModalId(null);
    setState((prev) => ({ ...prev, selection: nextSel }));
    if (isSelectionComplete(nextSel)) setPickerOpen(false);
  };

  const handleQuickPick = (shortcutSel, title) => {
    setExpandedCard(null);
    setOptionsModalId(null);
    setState((prev) => ({ ...prev, selection: { ...shortcutSel } }));
    setPickerOpen(false);
    showToast(`Loaded ${title}`);
  };

  const updateSubject = (id, patch, options = {}) => {
    const updated = subjects.map((sub) => (sub.id === id ? { ...sub, ...patch } : sub));
    if (options.syncTarget === false) {
      setState((prev) => ({
        ...prev,
        subjectsByKey: { ...prev.subjectsByKey, [currentKey]: updated },
      }));
      registerRowFeedback(updated, id, weightage);
      return;
    }
    commitSubjects(updated, id, targetSgpa, targetStrategy, targetEnabled, weightage);
  };

  const setAllInternalEntryMode = (nextMode) => {
    const updated = subjects.map((sub) =>
      sub.hasSEE ? { ...sub, internalEntryMode: nextMode } : sub
    );
    setState((prev) => ({
      ...prev,
      subjectsByKey: { ...prev.subjectsByKey, [currentKey]: updated },
    }));
    showToast(nextMode === "combined" ? "Switched all SEE courses to Combined /60" : "Switched all SEE courses to MSE + CIA");
  };

  const handleTargetToggle = (nextEnabled) => {
    if (nextEnabled) {
      setState((prev) => ({ ...prev, targetEnabled: true }));
      if (selectionReady && subjects.length > 0) {
        const synced = syncSubjectsWithTarget(subjects, targetSgpa, weightage, targetStrategy, true);
        setState((prev) => ({
          ...prev,
          targetEnabled: true,
          subjectsByKey: { ...prev.subjectsByKey, [currentKey]: synced },
        }));
        registerRowFeedback(synced, null, weightage);
      }
      window.requestAnimationFrame(() => targetInputRef.current?.focus());
    } else {
      setState((prev) => ({ ...prev, targetEnabled: false }));
    }
  };

  const handleTargetInputChange = (e) => {
    const raw = e.target.value;
    if (raw !== "" && !/^\d*\.?\d{0,2}$/.test(raw)) return;
    if (raw !== "" && raw !== ".") {
      const n = Number(raw);
      if (Number.isFinite(n) && n > 10) return;
    }
    setTargetInput(raw);
    const parsed = parseFloat(raw);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 10) {
      commitSubjects(subjects, null, parsed, targetStrategy, targetEnabled, weightage);
    }
  };

  const handleStrategyChange = (strategyId) => {
    commitSubjects(subjects, null, targetSgpa, strategyId, targetEnabled, weightage);
  };

  const handleAddCourseSubmit = (e) => {
    e.preventDefault();
    setNewCourseError("");
    const name = newCourse.name.trim();
    const credits = Number(newCourse.credits);
    const maxMarks = Math.max(1, Number(newCourse.maxMarks) || 100);
    if (!name) {
      setNewCourseError("Please enter a course name.");
      return;
    }
    if (!Number.isFinite(credits) || credits <= 0 || credits > 12) {
      setNewCourseError("Credits must be between 0.5 and 12.");
      return;
    }

    const id = `custom_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const entry = {
      id,
      code: newCourse.code.trim().toUpperCase(),
      name,
      credits,
      hasSEE: Boolean(newCourse.hasSEE),
      inputMode: newCourse.hasSEE ? "components" : "marks",
      internalEntryMode: "separate",
      marks: "",
      maxMarks: newCourse.hasSEE ? 100 : maxMarks,
      gradePoint: "",
      mse: "",
      mseMax: DEFAULT_COMPONENT_MAX.mseMax,
      mseScale: DEFAULT_COMPONENT_MAX.mseScale,
      internals: "",
      internalsMax: DEFAULT_COMPONENT_MAX.internalsMax,
      internalsScale: DEFAULT_COMPONENT_MAX.internalsScale,
      combinedInternals: "",
      seePredicted: "",
      seeMax: DEFAULT_COMPONENT_MAX.seeMax,
      seeScale: DEFAULT_COMPONENT_MAX.seeScale,
      modules: DEFAULT_COMPONENT_MAX.modules,
      marksPerModule: DEFAULT_COMPONENT_MAX.marksPerModule,
      targetGrade: "",
      isAudit: false,
      excludedGrade: "",
      seeLocked: false,
    };

    const nextSubjects = [...subjects, entry];
    commitSubjects(nextSubjects, id);
    setNewCourse({ name: "", code: "", credits: "3", hasSEE: true, maxMarks: "100" });
    setAddModalOpen(false);
    setHighlightedId(id);
    showToast(`Added "${name}" (${credits} cr)`);

    window.setTimeout(() => {
      rowRefs.current[id]?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 60);
    window.setTimeout(() => setHighlightedId((curr) => (curr === id ? null : curr)), 1600);
  };

  const removeSubject = (sub) => {
    setOptionsModalId(null);
    setConfirmDelete(false);
    if (expandedCard?.id === sub.id) setExpandedCard(null);
    commitSubjects(subjects.filter((s) => s.id !== sub.id));
    showToast(`Removed "${sub.name}"`);
  };

  const handleSaveSuggested = (openIssue) => {
    setSuggestError("");
    const parsed = parseSuggestedCourses(suggestText);
    if (parsed.length === 0) {
      setSuggestError("Add at least one course (e.g. Data Structures, 4, yes).");
      return;
    }
    commitSubjects(parsed);
    setSuggestOpen(false);
    showToast(`Saved ${parsed.length} course${parsed.length === 1 ? "" : "s"}`);

    if (openIssue) {
      const lines = parsed.map(
        (c) => `- ${c.name} | ${c.credits} cr | End-Sem: ${c.hasSEE ? "Yes" : `No (out of ${c.maxMarks})`}`
      );
      const title = `Course List Suggestion: ${fullSelectionLabel}`;
      const body = [`### Semester`, fullSelectionLabel, "", `### Courses`, ...lines, "", "_Submitted via DSU Hub._"].join("\n");
      window.open(
        `${REPO_ISSUES_URL}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`,
        "_blank",
        "noopener,noreferrer"
      );
    }
  };

  const handleExport = () => {
    try {
      const payload = { app: "dsu-hub-gpa-calculator", exportedAt: new Date().toISOString(), data: state };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `dsu-gpa-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast("Backup exported");
    } catch {
      showToast("Could not export backup");
    }
  };

  const handleImportFile = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const normalized = normalizeImportedState(parsed);
      if (!normalized) {
        showToast("Invalid backup file");
        return;
      }
      setExpandedCard(null);
      setOptionsModalId(null);
      setState(normalized);
      setTargetInput(String(normalized.targetSgpa));
      showToast("Backup imported");
    } catch {
      showToast("Could not read backup file");
    }
  };

  const handleReset = () => {
    setExpandedCard(null);
    setOptionsModalId(null);
    setRowDeltas({});
    setPulsedRows({});
    const fresh = createDefaultState();
    setState(fresh);
    setTargetInput(String(fresh.targetSgpa));
    try {
      localStorage.removeItem(GPA_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    showToast("Calculator reset");
  };

  const handleAddCompletedSem = (e) => {
    e.preventDefault();
    setSemError("");
    const label = newSem.label.trim() || `Semester ${completedSemesters.length + 1}`;
    const credits = Number(newSem.credits);
    const sgpa = Number(newSem.sgpa);
    if (!Number.isFinite(credits) || credits <= 0 || credits > 60) {
      setSemError("Credits must be between 1 and 60.");
      return;
    }
    if (!isFilled(newSem.sgpa) || sgpa < 0 || sgpa > 10) {
      setSemError("Enter an SGPA between 0.00 and 10.00.");
      return;
    }
    const nextIdx = completedSemesters.length + 2;
    setState((prev) => ({
      ...prev,
      completedSemesters: [
        ...prev.completedSemesters,
        { id: `sem_${Date.now()}`, label, credits: round2(credits), sgpa: round2(sgpa) },
      ],
    }));
    setNewSem({ label: `Semester ${Math.min(8, nextIdx)}`, credits: "20", sgpa: "" });
    showToast(`Added ${label}`);
  };

  const updateCompletedSem = (id, patch) => {
    setState((prev) => ({
      ...prev,
      completedSemesters: prev.completedSemesters.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    }));
  };

  const removeCompletedSem = (sem) => {
    setState((prev) => ({
      ...prev,
      completedSemesters: prev.completedSemesters.filter((row) => row.id !== sem.id),
    }));
    showToast(`Removed ${sem.label}`);
  };

  const activeGpa = mode === "sgpa" ? sgpaResult.sgpa : cgpaResult.cgpa;
  const activeMilestone = mode === "sgpa" ? sgpaResult.milestone : cgpaResult.milestone;
  const isEmptyCourseList = selectionReady && subjects.length === 0;
  const modalSubject = optionsModalId ? subjects.find((s) => s.id === optionsModalId) : null;
  const modalOutcome = modalSubject ? sgpaResult.outcomes[modalSubject.id] : null;

  return (
    <div className="gpa-page">
      {/* Clean Monochrome Hero matching Browse Papers & AttendanceCalculator */}
      <section className="gpa-hero">
        <div className="gpa-hero-inner">
          <div className="gpa-hero-top">
            <div>
              <h1>SGPA <span>&amp;</span> CGPA Calculator</h1>
              <p>DSU curriculum powered by EaseGPA data. Supports plus-sum inputs (e.g. 9+5+8+8), combined internals &amp; module targets.</p>
            </div>

            <div className="gpa-mode-switch" role="tablist" aria-label="Calculator mode">
              <span className={mode === "cgpa" ? "gpa-mode-thumb right" : "gpa-mode-thumb"} aria-hidden="true" />
              <button
                type="button"
                role="tab"
                aria-selected={mode === "sgpa"}
                className={mode === "sgpa" ? "gpa-mode-btn active" : "gpa-mode-btn"}
                onClick={() => setState((prev) => ({ ...prev, mode: "sgpa" }))}
              >
                SGPA
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "cgpa"}
                className={mode === "cgpa" ? "gpa-mode-btn active" : "gpa-mode-btn"}
                onClick={() => setState((prev) => ({ ...prev, mode: "cgpa" }))}
              >
                CGPA
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 30 / 70 Two-Column Workspace */}
      <div className="gpa-workspace">
        {/* LEFT STICKY SIDEBAR */}
        <aside className="gpa-sidebar">
          <section className="gpa-center-card" aria-live="polite">
            <MainRadialGauge
              value={activeGpa}
              label={mode === "sgpa" ? "SGPA" : "CGPA"}
              milestone={activeMilestone}
            />

            <p className="gpa-sub-metrics">
              {mode === "sgpa"
                ? `${sgpaResult.totalCredits}/${sgpaResult.registeredCredits} cr`
                : `${cgpaResult.totalCredits} cr`}
              <span className="gpa-sub-sep">·</span>
              {activeEquiv !== null ? `${activeEquiv.toFixed(1)}% equiv.` : "0.0% equiv."}
            </p>

            {mode === "sgpa" ? (
              <div className="gpa-dist-block">
                {sgpaResult.breakdown.length > 0 ? (
                  <>
                    <div className="gpa-seg-bar" role="img" aria-label="Credit distribution across grades">
                      {sgpaResult.breakdown.map((b) => (
                        <div
                          key={b.grade}
                          className={`gpa-seg grade-bg-${b.colorKey}`}
                          style={{ width: `${b.pct}%` }}
                          title={`${b.grade}: ${b.credits} cr (${b.pct.toFixed(0)}%)`}
                        >
                          {b.pct >= 14 ? b.grade : ""}
                        </div>
                      ))}
                    </div>
                    <div className="gpa-seg-legend">
                      {sgpaResult.breakdown.map((b) => (
                        <span key={b.grade} className="gpa-legend-item">
                          <i className={`grade-bg-${b.colorKey}`} />
                          {b.grade} <strong>{b.credits}cr</strong>
                        </span>
                      ))}
                    </div>
                  </>
                ) : (
                  <p className="gpa-dist-empty">Grade breakdown appears once you enter marks.</p>
                )}
              </div>
            ) : (
              <p className="gpa-dist-empty">
                <Award size={14} />{" "}
                {cgpaResult.hasAnyScore
                  ? `${cgpaResult.rows.length} semester${cgpaResult.rows.length === 1 ? "" : "s"} counted`
                  : "Add past semesters or score this semester."}
              </p>
            )}

            <div className="gpa-card-actions">
              <input
                ref={importInputRef}
                type="file"
                accept=".json,application/json"
                className="gpa-hidden-input"
                onChange={handleImportFile}
              />
              <button type="button" className="gpa-action-tile" onClick={() => importInputRef.current?.click()}>
                <Upload size={14} />
                <span>Import</span>
              </button>
              <button type="button" className="gpa-action-tile" onClick={handleExport}>
                <Download size={14} />
                <span>Export</span>
              </button>
              <button type="button" className="gpa-action-tile" onClick={handleReset}>
                <RotateCcw size={14} />
                <span>Reset</span>
              </button>
              <button
                type="button"
                className={targetEnabled ? "gpa-action-tile active" : "gpa-action-tile"}
                aria-pressed={targetEnabled}
                onClick={() => handleTargetToggle(!targetEnabled)}
              >
                <Target size={14} />
                <span>Target</span>
              </button>
            </div>
          </section>

          <section className="gpa-side-controls">
            <button
              type="button"
              className="gpa-side-row-btn"
              aria-expanded={pickerOpen}
              onClick={() => setPickerOpen((v) => !v)}
            >
              <span className="gpa-side-row-left">
                <span className={selectionReady ? "gpa-preset-dot ready" : "gpa-preset-dot"} />
                <strong>{sessionLabel}</strong>
              </span>
              <ChevronDown size={15} className={pickerOpen ? "rot" : ""} />
            </button>

            <div className={pickerOpen || !selectionReady ? "gpa-accordion open" : "gpa-accordion"}>
              <div className="gpa-accordion-inner">
                <div className="gpa-picker-inner">
                  <div className="gpa-pop-grid-2">
                    <label className="gpa-pop-field">
                      <span>Semester</span>
                      <select value={selection.semester} onChange={(e) => handleSelectionChange("semester", e.target.value)}>
                        <option value="">Choose…</option>
                        {SEMESTER_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>{o.label}</option>
                        ))}
                      </select>
                    </label>

                    {isCycleSem ? (
                      <label className="gpa-pop-field">
                        <span>Cycle</span>
                        <select value={selection.cycle} onChange={(e) => handleSelectionChange("cycle", e.target.value)}>
                          <option value="">Choose…</option>
                          <option value="chemistry">Chemistry</option>
                          <option value="physics">Physics</option>
                        </select>
                      </label>
                    ) : (
                      <label className="gpa-pop-field">
                        <span>Branch</span>
                        <select value={selection.branch} onChange={(e) => handleSelectionChange("branch", e.target.value)}>
                          <option value="">Choose…</option>
                          {BRANCH_OPTIONS.map((o) => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ))}
                        </select>
                      </label>
                    )}
                  </div>

                  <label className="gpa-pop-field">
                    <span>Marks Split</span>
                    <select
                      value={weightagePreset}
                      onChange={(e) => {
                        const nextPreset = e.target.value;
                        const nextW = getActiveWeightage(nextPreset, customWeights);
                        const synced = syncSubjectsWithTarget(subjects, targetSgpa, nextW, targetStrategy, targetEnabled);
                        setState((prev) => ({
                          ...prev,
                          weightagePreset: nextPreset,
                          ...(selectionReady ? { subjectsByKey: { ...prev.subjectsByKey, [currentKey]: synced } } : {}),
                        }));
                      }}
                    >
                      {WEIGHTAGE_PRESETS.map((p) => (
                        <option key={p.id} value={p.id}>{p.shortLabel}</option>
                      ))}
                    </select>
                  </label>

                  {weightagePreset === "custom" && (
                    <div className="gpa-pop-custom-weights">
                      <label>
                        MSE
                        <input
                          type="number"
                          min="0"
                          max="100"
                          value={customWeights.mse}
                          onChange={(e) =>
                            setState((prev) => ({
                              ...prev,
                              customWeights: { ...prev.customWeights, mse: Math.max(0, Number(e.target.value) || 0) },
                            }))
                          }
                        />
                      </label>
                      <label>
                        INT
                        <input
                          type="number"
                          min="0"
                          max="100"
                          value={customWeights.internals}
                          onChange={(e) =>
                            setState((prev) => ({
                              ...prev,
                              customWeights: { ...prev.customWeights, internals: Math.max(0, Number(e.target.value) || 0) },
                            }))
                          }
                        />
                      </label>
                      <label>
                        SEE
                        <input
                          type="number"
                          min="0"
                          max="100"
                          value={customWeights.see}
                          onChange={(e) =>
                            setState((prev) => ({
                              ...prev,
                              customWeights: { ...prev.customWeights, see: Math.max(0, Number(e.target.value) || 0) },
                            }))
                          }
                        />
                      </label>
                      <span className={normalizedWeights.isValid ? "ok" : "warn"}>
                        {normalizedWeights.rawSum}%
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="gpa-side-divider" />

            <div className="gpa-target-section">
              <div className="gpa-target-head">
                <span className="gpa-target-title"><Target size={14} /> Target SGPA</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={targetEnabled}
                  aria-label="Toggle live Target SGPA"
                  className={targetEnabled ? "gpa-switch on" : "gpa-switch"}
                  onClick={() => handleTargetToggle(!targetEnabled)}
                >
                  <span />
                </button>
              </div>

              <div className={targetEnabled ? "gpa-accordion open" : "gpa-accordion"}>
                <div className="gpa-accordion-inner">
                  <div className="gpa-target-body">
                    <div className="gpa-target-input-row">
                      <label className="gpa-score-box target-box">
                        <input
                          ref={targetInputRef}
                          type="text"
                          inputMode="decimal"
                          placeholder="9.0"
                          aria-label="Target SGPA value"
                          value={targetInput}
                          onChange={handleTargetInputChange}
                        />
                        <span>/10</span>
                      </label>

                      {targetResult?.status === "reachable" && (
                        <span className="gpa-t-badge ok">Live · {targetResult.solvedSgpa.toFixed(2)}</span>
                      )}
                      {targetResult?.status === "unreachable" && (
                        <span className="gpa-t-badge warn">Max {targetResult.maxAchievable.toFixed(2)}</span>
                      )}
                      {(targetResult?.status === "needs-internals" || targetResult?.status === "incomplete-internals") && (
                        <span className="gpa-t-badge warn">{targetResult.missingCount} left</span>
                      )}
                      {targetResult?.status === "achieved" && (
                        <span className="gpa-t-badge ok">Met</span>
                      )}
                    </div>

                    <div className="gpa-strategy-row" role="group" aria-label="Target strategy">
                      {TARGET_STRATEGIES.map((st) => (
                        <button
                          key={st.id}
                          type="button"
                          title={st.desc}
                          className={targetStrategy === st.id ? "gpa-strategy-pill active" : "gpa-strategy-pill"}
                          onClick={() => handleStrategyChange(st.id)}
                        >
                          {st.label}
                        </button>
                      ))}
                    </div>

                    <p className="gpa-target-hint">
                      {targetResult?.status === "needs-internals" || targetResult?.status === "incomplete-internals"
                        ? `Enter MSE & INT (or Combined) on ${targetResult.missingCount} more SEE course${targetResult.missingCount === 1 ? "" : "s"}.`
                        : "Updates unlocked SEE live. Edit or lock any SEE to pin it."}
                    </p>
                  </div>
                </div>
              </div>
            </div>

            {mode === "sgpa" && selectionReady && (
              <>
                <div className="gpa-side-divider" />
                <button
                  type="button"
                  className="gpa-add-full"
                  onClick={() => {
                    setNewCourseError("");
                    setAddModalOpen(true);
                  }}
                >
                  <Plus size={16} /> Add course
                </button>
              </>
            )}
          </section>
        </aside>

        {/* RIGHT MAIN COLUMN */}
        <div className="gpa-main-col">
          {mode === "sgpa" ? (
            <>
              {!selectionReady ? (
                <section className="gpa-empty-state">
                  <div className="gpa-empty-icon"><GraduationCap size={24} /></div>
                  <h3>Choose your semester</h3>
                  <p>Pick a cycle (Sem 1) or branch (Sem 3 / Sem 5) below, or use the selector on the left.</p>
                  <div className="gpa-shortcut-groups">
                    {groupedShortcuts.map((group) => (
                      <div key={group.label} className="gpa-shortcut-group">
                        <span className="gpa-shortcut-label">{group.label}</span>
                        <div className="gpa-shortcuts">
                          {group.items.map((sc) => (
                            <button
                              key={sc.key}
                              type="button"
                              className="gpa-chip"
                              onClick={() => handleQuickPick(sc.selection, sc.title)}
                            >
                              {sc.title.replace(/^Sem \d+ · /, "").replace(/ · Sem \d+$/, "")}
                              <small>{sc.totalCredits} cr</small>
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              ) : isEmptyCourseList ? (
                <section className="gpa-empty-state">
                  <div className="gpa-empty-icon">
                    {hasSeed ? <GraduationCap size={22} /> : <Users size={22} />}
                  </div>
                  <h3>
                    {hasSeed
                      ? `All courses cleared for ${sessionLabel}`
                      : `No courses listed for ${sessionLabel} yet`}
                  </h3>
                  <p>
                    {hasSeed
                      ? "Restore the default course list for this semester, or add your own custom courses."
                      : "Add your courses to start right away — or share them so classmates get them preloaded too."}
                  </p>
                  <div className="gpa-empty-actions">
                    {hasSeed && (
                      <button
                        type="button"
                        className="gpa-add-primary"
                        onClick={() => {
                          const restored = cloneCurriculumSubjects(selection) || [];
                          commitSubjects(restored);
                          showToast(`Restored ${restored.length} courses`);
                        }}
                      >
                        <RotateCcw size={14} /> Restore {sessionLabel}
                      </button>
                    )}
                    <button
                      type="button"
                      className={hasSeed ? "gpa-tool-btn" : "gpa-add-primary"}
                      onClick={() => {
                        setNewCourseError("");
                        setAddModalOpen(true);
                      }}
                    >
                      <Plus size={15} /> Add course
                    </button>
                    {!hasSeed && (
                      <button
                        type="button"
                        className="gpa-tool-btn"
                        onClick={() => {
                          setSuggestError("");
                          setSuggestOpen(true);
                        }}
                      >
                        <Users size={15} /> Suggest courses
                      </button>
                    )}
                  </div>
                </section>
              ) : (
                <section className="gpa-list">
                  {subjects.some((s) => s.hasSEE && !s.isAudit && !s.excludedGrade && s.entryMode !== "grade") && (() => {
                    const seeList = subjects.filter((s) => s.hasSEE && !s.isAudit && !s.excludedGrade && s.entryMode !== "grade");
                    const allCombined = seeList.length > 0 && seeList.every((s) => s.internalEntryMode === "combined");
                    const allSeparate = seeList.length > 0 && seeList.every((s) => s.internalEntryMode !== "combined");
                    return (
                      <div className="gpa-list-toolbar">
                        <div className="gpa-entry-toggle" role="group" aria-label="Global internal marks entry mode">
                          <button
                            type="button"
                            className={allSeparate ? "active" : ""}
                            onClick={() => setAllInternalEntryMode("separate")}
                          >
                            MSE + CIA
                          </button>
                          <button
                            type="button"
                            className={allCombined ? "active" : ""}
                            onClick={() => setAllInternalEntryMode("combined")}
                          >
                            Combined /60
                          </button>
                        </div>
                        <span className="gpa-toolbar-hint">
                          Pick a <strong>Target Grade (O, A+, A…)</strong> on any course to plan SEE &amp; modules
                        </span>
                      </div>
                    );
                  })()}
                  {subjects.map((sub) => {
                    const outcome = sgpaResult.outcomes[sub.id];
                    if (!outcome) return null;

                    const isComponentMode = outcome.mode === "components" && sub.hasSEE;
                    const isCombined = isComponentMode && sub.internalEntryMode === "combined";
                    const effWeight = getSubjectWeightage(sub, weightage);
                    const effNorm = getNormalizedWeights(effWeight);
                    const combinedMax = round2(effNorm.mse + effNorm.internals);
                    const targetAlloc = targetEnabled ? targetResult?.allocations?.[sub.id] : null;
                    const weightImpact = getSubjectWeightImpact(
                      outcome.credits,
                      sgpaResult.totalCredits || sgpaResult.registeredCredits
                    );
                    const rowDelta = rowDeltas[sub.id];
                    const flipLabel = pulsedRows[sub.id];
                    const isHovered = hoveredRowId === sub.id;
                    const isHighlighted = highlightedId === sub.id;
                    const expandedMode = expandedCard?.id === sub.id ? expandedCard.mode : null;

                    const mseMax = Number(sub.mseMax) || 40;
                    const intMax = Number(sub.internalsMax) || 40;
                    const seeMax = Math.max(1, Number(sub.seeMax) || 80);
                    const marksMax = Math.max(1, Number(sub.maxMarks) || 100);

                    const mseExprSum = typeof sub.mse === "string" && sub.mse.includes("+") ? parseMarkExpression(sub.mse) : null;
                    const intExprSum = typeof sub.internals === "string" && sub.internals.includes("+") ? parseMarkExpression(sub.internals) : null;
                    const combExprSum = typeof sub.combinedInternals === "string" && sub.combinedInternals.includes("+") ? parseMarkExpression(sub.combinedInternals) : null;
                    const marksExprSum = typeof sub.marks === "string" && sub.marks.includes("+") ? parseMarkExpression(sub.marks) : null;

                    const modulePlan =
                      isComponentMode && sub.targetGrade
                        ? computeModulesToStudy(sub, sub.targetGrade, weightage)
                        : null;

                    const toggleCardSummary = () => {
                      setExpandedCard((curr) =>
                        curr?.id === sub.id && curr.mode === "summary"
                          ? null
                          : { id: sub.id, mode: "summary" }
                      );
                    };

                    return (
                      <article
                        key={sub.id}
                        ref={(el) => { rowRefs.current[sub.id] = el; }}
                        className={[
                          "gpa-row",
                          outcome.excluded ? "excluded" : "",
                          flipLabel || isHighlighted ? "grade-pulse" : "",
                          expandedMode ? "is-expanded" : "",
                          sub.seeLocked && isComponentMode ? "locked" : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        onMouseEnter={() => setHoveredRowId(sub.id)}
                        onMouseLeave={() => setHoveredRowId(null)}
                        onClick={toggleCardSummary}
                      >
                        <div className="gpa-row-line">
                          <SubjectGradeRing outcome={outcome} />

                          <div className="gpa-row-meta">
                            <div className="gpa-row-title-wrap">
                              <span className="gpa-row-title">{sub.name}</span>
                              {flipLabel && <span className="gpa-flip-chip">{flipLabel}</span>}
                              {rowDelta !== undefined && Math.abs(rowDelta) >= 0.01 ? (
                                <span className={rowDelta > 0 ? "gpa-delta pos" : "gpa-delta neg"}>
                                  {rowDelta > 0 ? "+" : ""}{rowDelta.toFixed(2)} SGPA
                                </span>
                              ) : (
                                isHovered &&
                                !outcome.excluded &&
                                weightImpact > 0 && (
                                  <span className="gpa-delta hint">±{weightImpact.toFixed(2)} / grade</span>
                                )
                              )}
                            </div>
                            <div className="gpa-row-sub">
                              {sub.code && <span>{sub.code}</span>}
                              <span>{sub.code ? "· " : ""}{sub.credits} cr</span>
                              {isComponentMode && (
                                <span className="gpa-split-tag">
                                  {round2(effNorm.mse)}/{round2(effNorm.internals)}/{round2(effNorm.see)}
                                </span>
                              )}
                              {!sub.hasSEE && (
                                <span className="gpa-split-tag">Int /{marksMax}</span>
                              )}
                              {outcome.hasScore && outcome.percentage !== null && (
                                <span className="gpa-total-inline">· {outcome.percentage.toFixed(1)}%</span>
                              )}
                              {outcome.excluded && <span className="gpa-tag warn">{outcome.excludedLabel}</span>}
                              {targetAlloc?.locked && <span className="gpa-tag locked">Pinned</span>}
                              {isComponentMode && (
                                <select
                                  className={sub.targetGrade ? "gpa-target-inline active" : "gpa-target-inline"}
                                  aria-label={`Target grade for ${sub.name}`}
                                  value={sub.targetGrade || ""}
                                  onClick={(e) => e.stopPropagation()}
                                  onChange={(e) => {
                                    e.stopPropagation();
                                    const nextGrade = e.target.value;
                                    updateSubject(sub.id, { targetGrade: nextGrade }, { syncTarget: false });
                                    if (nextGrade) setExpandedCard({ id: sub.id, mode: "summary" });
                                  }}
                                >
                                  <option value="">Target Grade…</option>
                                  {TARGET_GRADE_BANDS.map((band) => (
                                    <option key={band.grade} value={band.grade}>
                                      Target: {band.grade} ({band.points})
                                    </option>
                                  ))}
                                </select>
                              )}
                            </div>
                          </div>

                          <div className="gpa-row-right" onClick={(e) => e.stopPropagation()}>
                            {isComponentMode ? (
                              <div className="gpa-tri-marks">
                                {isCombined ? (
                                  <label className={expandedMode === "combinedInternals" ? "gpa-mini-input wide active" : "gpa-mini-input wide"}>
                                    <span>CIA/{combinedMax}</span>
                                    <input
                                      type="text"
                                      inputMode="decimal"
                                      placeholder={`/${combinedMax}`}
                                      aria-label={`Combined internals for ${sub.name}`}
                                      value={sub.combinedInternals || ""}
                                      onFocus={() => setExpandedCard({ id: sub.id, mode: "combinedInternals" })}
                                      onClick={() => setExpandedCard({ id: sub.id, mode: "combinedInternals" })}
                                      onChange={(e) => {
                                        const raw = e.target.value;
                                        if (!isValidMarkExpression(raw)) return;
                                        const val = parseMarkExpression(raw);
                                        if (!raw.includes("+") && val !== null && val > combinedMax) {
                                          updateSubject(sub.id, { combinedInternals: String(combinedMax) });
                                          return;
                                        }
                                        updateSubject(sub.id, { combinedInternals: raw });
                                      }}
                                    />
                                    {combExprSum !== null && <em className="gpa-expr-sum">= {Math.min(combinedMax, combExprSum)}</em>}
                                  </label>
                                ) : (
                                  <>
                                    <label className={expandedMode === "mse" ? "gpa-mini-input active" : "gpa-mini-input"}>
                                      <span>MSE</span>
                                      <input
                                        type="text"
                                        inputMode="decimal"
                                        placeholder={`/${mseMax}`}
                                        aria-label={`Mid Sem marks for ${sub.name}`}
                                        value={sub.mse}
                                        onFocus={() => setExpandedCard({ id: sub.id, mode: "mse" })}
                                        onClick={() => setExpandedCard({ id: sub.id, mode: "mse" })}
                                        onChange={(e) => {
                                          const raw = e.target.value;
                                          if (!isValidMarkExpression(raw)) return;
                                          const val = parseMarkExpression(raw);
                                          if (!raw.includes("+") && val !== null && val > mseMax) {
                                            updateSubject(sub.id, { mse: String(mseMax) });
                                            return;
                                          }
                                          updateSubject(sub.id, { mse: raw });
                                        }}
                                      />
                                      {mseExprSum !== null && <em className="gpa-expr-sum">= {Math.min(mseMax, mseExprSum)}</em>}
                                    </label>
                                    <label className={expandedMode === "internals" ? "gpa-mini-input active" : "gpa-mini-input"}>
                                      <span>CIA</span>
                                      <input
                                        type="text"
                                        inputMode="decimal"
                                        placeholder={`/${intMax}`}
                                        aria-label={`Internal marks for ${sub.name}`}
                                        value={sub.internals}
                                        onFocus={() => setExpandedCard({ id: sub.id, mode: "internals" })}
                                        onClick={() => setExpandedCard({ id: sub.id, mode: "internals" })}
                                        onChange={(e) => {
                                          const raw = e.target.value;
                                          if (!isValidMarkExpression(raw)) return;
                                          const val = parseMarkExpression(raw);
                                          if (!raw.includes("+") && val !== null && val > intMax) {
                                            updateSubject(sub.id, { internals: String(intMax) });
                                            return;
                                          }
                                          updateSubject(sub.id, { internals: raw });
                                        }}
                                      />
                                      {intExprSum !== null && <em className="gpa-expr-sum">= {Math.min(intMax, intExprSum)}</em>}
                                    </label>
                                  </>
                                )}
                                <label className={expandedMode === "seePredicted" ? "gpa-mini-input accent active" : "gpa-mini-input accent"}>
                                  <span>SEE</span>
                                  <input
                                    type="text"
                                    inputMode="decimal"
                                    placeholder={`/${seeMax}`}
                                    aria-label={`End Sem marks for ${sub.name}`}
                                    value={sub.seePredicted}
                                    onFocus={() => setExpandedCard({ id: sub.id, mode: "seePredicted" })}
                                    onClick={() => setExpandedCard({ id: sub.id, mode: "seePredicted" })}
                                    onChange={(e) => {
                                      const raw = e.target.value;
                                      if (!isValidMarkExpression(raw)) return;
                                      const parsed = parseMarkExpression(raw);
                                      const val = !raw.includes("+") && parsed !== null && parsed > seeMax ? String(seeMax) : raw;
                                      if (targetEnabled) {
                                        updateSubject(sub.id, { seePredicted: val, seeLocked: val !== "" });
                                      } else {
                                        updateSubject(sub.id, { seePredicted: val });
                                      }
                                    }}
                                  />
                                </label>
                                <button
                                  type="button"
                                  className={sub.seeLocked ? "gpa-lock-btn active" : "gpa-lock-btn"}
                                  aria-pressed={Boolean(sub.seeLocked)}
                                  title={sub.seeLocked ? "Unlock SEE" : "Pin SEE mark"}
                                  onClick={() => updateSubject(sub.id, { seeLocked: !sub.seeLocked })}
                                >
                                  {sub.seeLocked ? <Lock size={13} /> : <Unlock size={13} />}
                                </button>
                              </div>
                            ) : outcome.mode === "points" ? (
                              <label className="gpa-score-box">
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  placeholder="0–10"
                                  aria-label={`Grade point for ${sub.name}`}
                                  value={sub.gradePoint}
                                  onChange={(e) => {
                                    const raw = e.target.value;
                                    if (raw !== "" && !/^\d*\.?\d*$/.test(raw)) return;
                                    updateSubject(sub.id, {
                                      gradePoint: raw === "" ? "" : Number(raw) > 10 ? "10" : raw,
                                    });
                                  }}
                                />
                                <span>GP</span>
                              </label>
                            ) : (
                              <div className="gpa-marks-col">
                                <label className={expandedMode === "marks" ? "gpa-score-box active" : "gpa-score-box"}>
                                  <input
                                    type="text"
                                    inputMode="decimal"
                                    placeholder="—"
                                    aria-label={`Marks out of ${marksMax} for ${sub.name}`}
                                    value={sub.marks}
                                    onFocus={() => setExpandedCard({ id: sub.id, mode: "marks" })}
                                    onClick={() => setExpandedCard({ id: sub.id, mode: "marks" })}
                                    onChange={(e) => {
                                      const raw = e.target.value;
                                      if (!isValidMarkExpression(raw)) return;
                                      const parsed = parseMarkExpression(raw);
                                      if (!raw.includes("+") && parsed !== null && parsed > marksMax) {
                                        updateSubject(sub.id, { marks: String(marksMax) });
                                        return;
                                      }
                                      updateSubject(sub.id, { marks: raw });
                                    }}
                                  />
                                  <span>/{marksMax}</span>
                                </label>
                                {marksExprSum !== null && <em className="gpa-expr-sum">= {Math.min(marksMax, marksExprSum)}</em>}
                              </div>
                            )}

                            <button
                              type="button"
                              className="gpa-more-btn"
                              aria-label={`Course options for ${sub.name}`}
                              onClick={() => {
                                setConfirmDelete(false);
                                setOptionsModalId(sub.id);
                              }}
                            >
                              <MoreHorizontal size={16} />
                            </button>
                          </div>
                        </div>

                        {/* Expandable Drawer: Internal Entry Toggle, Dynamic Sliders & Min. Modules to Study */}
                        {expandedMode && (
                          <div className="gpa-drawer" onClick={(e) => e.stopPropagation()}>
                            {isComponentMode && (
                              <div className="gpa-drawer-top">
                                <div className="gpa-entry-toggle" role="group" aria-label="Internal marks entry mode">
                                  <button
                                    type="button"
                                    className={!isCombined ? "active" : ""}
                                    onClick={() => updateSubject(sub.id, { internalEntryMode: "separate" })}
                                  >
                                    MSE + CIA
                                  </button>
                                  <button
                                    type="button"
                                    className={isCombined ? "active" : ""}
                                    onClick={() => updateSubject(sub.id, { internalEntryMode: "combined" })}
                                  >
                                    Combined /{combinedMax}
                                  </button>
                                </div>
                                <span className="gpa-expr-hint">Tip: type sums like 9+5+8+8</span>
                              </div>
                            )}

                            {isComponentMode && !isCombined && (expandedMode === "summary" || expandedMode === "mse") && (
                              <DynamicGradeSlider
                                label="Mid Sem (MSE)"
                                weightLabel={`${round2(effNorm.mse)}%`}
                                value={sub.mse}
                                max={mseMax}
                                step={0.5}
                                ticks={computeFieldGradeTicks(sub, "mse", weightage)}
                                onChange={(val) => updateSubject(sub.id, { mse: val })}
                              />
                            )}

                            {isComponentMode && !isCombined && (expandedMode === "summary" || expandedMode === "internals") && (
                              <DynamicGradeSlider
                                label="Internals (CIA)"
                                weightLabel={`${round2(effNorm.internals)}%`}
                                value={sub.internals}
                                max={intMax}
                                step={0.5}
                                ticks={computeFieldGradeTicks(sub, "internals", weightage)}
                                onChange={(val) => updateSubject(sub.id, { internals: val })}
                              />
                            )}

                            {isComponentMode && isCombined && (expandedMode === "summary" || expandedMode === "combinedInternals") && (
                              <DynamicGradeSlider
                                label="Combined Internals"
                                weightLabel={`${combinedMax}%`}
                                value={sub.combinedInternals || ""}
                                max={combinedMax}
                                step={0.5}
                                ticks={computeFieldGradeTicks(sub, "combinedInternals", weightage)}
                                onChange={(val) => updateSubject(sub.id, { combinedInternals: val })}
                              />
                            )}

                            {isComponentMode && (expandedMode === "summary" || expandedMode === "seePredicted") && (
                              <DynamicGradeSlider
                                label="End Sem (SEE)"
                                weightLabel={`${round2(effNorm.see)}%`}
                                value={sub.seePredicted}
                                max={seeMax}
                                step={1}
                                ticks={computeFieldGradeTicks(sub, "seePredicted", weightage)}
                                targetMarker={targetAlloc ? (targetAlloc.requiredSee / targetAlloc.seeMax) * 100 : null}
                                onChange={(val) =>
                                  updateSubject(sub.id, targetEnabled ? { seePredicted: val, seeLocked: true } : { seePredicted: val })
                                }
                              />
                            )}

                            {outcome.mode === "marks" && (expandedMode === "summary" || expandedMode === "marks") && (
                              <DynamicGradeSlider
                                label="Marks"
                                weightLabel={`out of ${marksMax}`}
                                value={sub.marks}
                                max={marksMax}
                                step={0.5}
                                ticks={computeFieldGradeTicks(sub, "marks", weightage)}
                                onChange={(val) => updateSubject(sub.id, { marks: val })}
                              />
                            )}

                            {/* EaseGPA: Target Grade & Min. Modules to Study */}
                            {isComponentMode && (
                              <div className="gpa-module-planner">
                                <div className="gpa-internal-summary-bar">
                                  <span>Internal Marks</span>
                                  <strong>
                                    {outcome.component?.fixedContrib ? round2(outcome.component.fixedContrib) : 0} / {combinedMax}
                                  </strong>
                                </div>

                                <label className="gpa-target-grade-field">
                                  <span className="gpa-module-title">
                                    <BookOpen size={13} /> Target Grade
                                  </span>
                                  <select
                                    className="gpa-target-grade-select"
                                    aria-label={`Select target grade for ${sub.name}`}
                                    value={sub.targetGrade || ""}
                                    onChange={(e) =>
                                      updateSubject(sub.id, { targetGrade: e.target.value }, { syncTarget: false })
                                    }
                                  >
                                    <option value="">Choose target grade (O, A+, A…)</option>
                                    {TARGET_GRADE_BANDS.map((band) => (
                                      <option key={band.grade} value={band.grade}>
                                        {band.grade} — {band.points} grade points (≥ {band.min} marks)
                                      </option>
                                    ))}
                                  </select>
                                </label>

                                {modulePlan && (
                                  <div className={`gpa-module-card ${modulePlan.alreadySecured ? "ok" : modulePlan.reachable ? "info" : "warn"}`}>
                                    <div className="gpa-module-kpis">
                                      <div className="gpa-mod-kpi">
                                        <span>Scaled down</span>
                                        <strong>
                                          {modulePlan.seeNeededScaled}<small>/{modulePlan.seeScale}</small>
                                        </strong>
                                      </div>
                                      <div className="gpa-mod-kpi">
                                        <span>Target Marks</span>
                                        <strong>
                                          {modulePlan.seeActual}<small>/{modulePlan.seeMax}</small>
                                        </strong>
                                      </div>
                                      <div className="gpa-mod-kpi accent">
                                        <span>Per Module</span>
                                        <strong>
                                          {modulePlan.perModule}<small>/{modulePlan.marksPerModule}</small>
                                        </strong>
                                      </div>
                                    </div>

                                    <div className={`gpa-min-modules-bar ${modulePlan.alreadySecured ? "ok" : modulePlan.reachable ? "info" : "warn"}`}>
                                      {modulePlan.alreadySecured ? (
                                        <>
                                          <span>{modulePlan.grade} Secured from Internals</span>
                                          <strong>{modulePlan.internalContrib.toFixed(1)} / {modulePlan.internalMax}</strong>
                                        </>
                                      ) : !modulePlan.reachable ? (
                                        <>
                                          <span>{modulePlan.grade} Unreachable (max {modulePlan.seeMax}/{modulePlan.seeMax} SEE)</span>
                                          <strong>0 left</strong>
                                        </>
                                      ) : (
                                        <>
                                          <span>Min. Modules to Study</span>
                                          <strong>{modulePlan.minModules} of {modulePlan.modules}</strong>
                                        </>
                                      )}
                                    </div>

                                    <div className="gpa-module-grid">
                                      {modulePlan.moduleList.map((m) => (
                                        <div
                                          key={m.label}
                                          className={`gpa-mod-card ${m.isMsePrep && m.required ? "mse" : m.required ? "req" : m.skipped ? "skip" : ""}`}
                                        >
                                          <strong className="gpa-mod-name">{m.label}</strong>
                                          <span className="gpa-mod-mark">
                                            {modulePlan.alreadySecured ? "0" : modulePlan.perModule}/{modulePlan.marksPerModule}
                                          </span>
                                          {m.isMsePrep && m.required && <small className="gpa-mod-tag">MSE prep</small>}
                                          {m.skipped && <small className="gpa-mod-tag skip">skip</small>}
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                )}
                              </div>
                            )}

                            <div className="gpa-drawer-foot">
                              {isComponentMode && outcome.component?.hasAny ? (
                                <span className="gpa-contrib-mini">
                                  {isCombined
                                    ? `${outcome.component.fixedContrib.toFixed(1)} (CIA) + ${outcome.component.seeContrib.toFixed(1)} (SEE) = `
                                    : `${outcome.component.mseContrib.toFixed(1)} + ${outcome.component.internalsContrib.toFixed(1)} + ${outcome.component.seeContrib.toFixed(1)} = `}
                                  <strong>{outcome.component.totalPct.toFixed(1)}% ({outcome.grade})</strong>
                                </span>
                              ) : outcome.hasScore && outcome.percentage !== null ? (
                                <span className="gpa-contrib-mini">
                                  Scaled: <strong>{outcome.percentage.toFixed(1)}% ({outcome.grade})</strong>
                                </span>
                              ) : (
                                <span className="gpa-contrib-mini">Marks along each bar show where each grade begins.</span>
                              )}
                              <button type="button" className="gpa-done-link" onClick={() => setExpandedCard(null)}>
                                Done
                              </button>
                            </div>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </section>
              )}

              {!isEmptyCourseList && selectionReady && (
                <div className="gpa-suggest-row">
                  <button
                    type="button"
                    className="gpa-suggest-link"
                    onClick={() => {
                      setSuggestError("");
                      setSuggestOpen(true);
                    }}
                  >
                    <Users size={13} /> Missing a branch or semester? Suggest courses
                  </button>
                </div>
              )}
            </>
          ) : (
            <>
              {/* EaseGPA: CGPA Target Planner (Required Semester SGPA) */}
              <section className="gpa-planner-card">
                <div className="gpa-cgpa-top">
                  <div>
                    <h2>CGPA Target Planner</h2>
                    <p>Find the exact SGPA you need this semester to hit your target CGPA.</p>
                  </div>
                  {cgpaResult.hasAnyScore && (
                    <button
                      type="button"
                      className="gpa-tool-btn"
                      onClick={() =>
                        setState((prev) => ({
                          ...prev,
                          planner: {
                            ...prev.planner,
                            currentCgpa: cgpaResult.cgpa.toFixed(2),
                          },
                        }))
                      }
                    >
                      Use current ({cgpaResult.cgpa.toFixed(2)})
                    </button>
                  )}
                </div>

                <div className="gpa-planner-grid">
                  <label className="gpa-pop-field">
                    <span>Current Semester</span>
                    <select
                      value={planner?.semester || "3"}
                      onChange={(e) =>
                        setState((prev) => ({
                          ...prev,
                          planner: { ...prev.planner, semester: e.target.value },
                        }))
                      }
                    >
                      {SEMESTER_OPTIONS.map((s) => (
                        <option key={s.value} value={s.value}>{s.label}</option>
                      ))}
                    </select>
                  </label>
                  <label className="gpa-pop-field">
                    <span>Current CGPA {planner?.semester === "1" ? "(not needed)" : ""}</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      placeholder="e.g. 8.20"
                      disabled={planner?.semester === "1"}
                      value={planner?.semester === "1" ? "" : planner?.currentCgpa || ""}
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (raw !== "" && !/^\d*\.?\d{0,2}$/.test(raw)) return;
                        if (raw !== "" && raw !== "." && Number(raw) > 10) return;
                        setState((prev) => ({
                          ...prev,
                          planner: { ...prev.planner, currentCgpa: raw },
                        }));
                      }}
                    />
                  </label>
                  <label className="gpa-pop-field">
                    <span>Target CGPA</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      placeholder="e.g. 8.50"
                      value={planner?.targetCgpa || ""}
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (raw !== "" && !/^\d*\.?\d{0,2}$/.test(raw)) return;
                        if (raw !== "" && raw !== "." && Number(raw) > 10) return;
                        setState((prev) => ({
                          ...prev,
                          planner: { ...prev.planner, targetCgpa: raw },
                        }));
                      }}
                    />
                  </label>
                </div>

                {plannerResult && (
                  <div
                    className={`gpa-planner-result ${
                      plannerResult.alreadyMet
                        ? "ok"
                        : plannerResult.achievable
                          ? "info"
                          : "warn"
                    }`}
                  >
                    <div>
                      <span className="gpa-planner-kicker">Required Semester SGPA</span>
                      <strong>
                        {plannerResult.alreadyMet
                          ? "0.00 (Already met)"
                          : plannerResult.achievable
                            ? `${plannerResult.requiredSgpa.toFixed(2)} / 10.00`
                            : `${plannerResult.requiredSgpa.toFixed(2)} (Unreachable)`}
                      </strong>
                    </div>
                    <div className="gpa-planner-meta">
                      <span>Max possible CGPA: <strong>{plannerResult.maxPossibleCgpa.toFixed(2)}</strong></span>
                      <span className={`gpa-t-badge ${plannerResult.achievable ? "ok" : "warn"}`}>
                        {plannerResult.alreadyMet
                          ? "On track"
                          : plannerResult.achievable
                            ? "Achievable"
                            : "Needs >10.00"}
                      </span>
                    </div>
                  </div>
                )}
              </section>

              {/* Completed Semesters (Weighted CGPA) */}
              <section className="gpa-cgpa-card">
                <div className="gpa-cgpa-top">
                  <div>
                    <h2>Completed Semesters</h2>
                    <p>Enter past semesters with total credits and SGPA for exact credit-weighted CGPA.</p>
                  </div>
                  <label className="gpa-live-toggle">
                    <input
                      type="checkbox"
                      checked={includeLiveSemester}
                      onChange={(e) => setState((prev) => ({ ...prev, includeLiveSemester: e.target.checked }))}
                    />
                    <span>Include live semester {sgpaResult.hasAnyScore ? `(${sgpaResult.sgpa.toFixed(2)})` : ""}</span>
                  </label>
                </div>

                <SemesterTrendChart rows={cgpaResult.rows} />

                <div className="gpa-sem-list">
                  {completedSemesters.map((sem) => (
                    <div className="gpa-sem-row" key={sem.id}>
                      <input
                        type="text"
                        className="gpa-sem-name"
                        value={sem.label}
                        onChange={(e) => updateCompletedSem(sem.id, { label: e.target.value })}
                      />
                      <label className="gpa-score-box">
                        <input
                          type="text"
                          inputMode="decimal"
                          value={sem.credits}
                          onChange={(e) => {
                            const raw = e.target.value;
                            if (raw !== "" && !/^\d*\.?\d*$/.test(raw)) return;
                            updateCompletedSem(sem.id, { credits: raw === "" ? "" : raw });
                          }}
                        />
                        <span>cr</span>
                      </label>
                      <label className="gpa-score-box">
                        <input
                          type="text"
                          inputMode="decimal"
                          value={sem.sgpa}
                          onChange={(e) => {
                            const raw = e.target.value;
                            if (raw !== "" && !/^\d*\.?\d*$/.test(raw)) return;
                            updateCompletedSem(sem.id, {
                              sgpa: raw === "" ? "" : Number(raw) > 10 ? "10" : raw,
                            });
                          }}
                        />
                        <span>SGPA</span>
                      </label>
                      <button
                        type="button"
                        className="gpa-more-btn danger"
                        aria-label={`Remove ${sem.label}`}
                        onClick={() => removeCompletedSem(sem)}
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  ))}

                  {includeLiveSemester && sgpaResult.hasAnyScore && (
                    <div className="gpa-sem-row live">
                      <div className="gpa-sem-live-label">
                        <strong>{activeSemLabel}</strong>
                        <span>Pulled live from SGPA tab</span>
                      </div>
                      <span className="gpa-sem-live-stat">{sgpaResult.totalCredits} cr</span>
                      <strong className="gpa-sem-live-stat gpa">{sgpaResult.sgpa.toFixed(2)}</strong>
                    </div>
                  )}
                </div>

                <form className="gpa-add-sem" onSubmit={handleAddCompletedSem}>
                  <input
                    type="text"
                    placeholder="Semester 1"
                    value={newSem.label}
                    onChange={(e) => setNewSem((p) => ({ ...p, label: e.target.value }))}
                  />
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="Credits"
                    value={newSem.credits}
                    onChange={(e) => {
                      const raw = e.target.value;
                      if (raw !== "" && !/^\d*\.?\d*$/.test(raw)) return;
                      setNewSem((p) => ({ ...p, credits: raw }));
                    }}
                  />
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="SGPA (0–10)"
                    value={newSem.sgpa}
                    onChange={(e) => {
                      const raw = e.target.value;
                      if (raw !== "" && !/^\d*\.?\d*$/.test(raw)) return;
                      setNewSem((p) => ({ ...p, sgpa: Number(raw) > 10 ? "10" : raw }));
                    }}
                  />
                  <button type="submit" className="gpa-add-primary">
                    <Plus size={15} /> Add
                  </button>
                </form>
                {semError && <p className="gpa-form-error" role="alert">{semError}</p>}
              </section>
            </>
          )}

          {/* Grading Scale & Formula */}
          <section className="gpa-rules-wrap">
            <button
              type="button"
              className="gpa-rules-trigger"
              aria-expanded={showRules}
              onClick={() => setShowRules((v) => !v)}
            >
              <Info size={14} />
              <span>Grading scale &amp; formula</span>
              <ChevronDown size={14} className={showRules ? "rot" : ""} />
            </button>

            <div className={showRules ? "gpa-accordion open" : "gpa-accordion"}>
              <div className="gpa-accordion-inner">
                <div className="gpa-rules-card">
                  <div className="gpa-scale-grid">
                    {DSU_GRADE_SCALE.map((band) => (
                      <div key={band.grade} className="gpa-scale-tile">
                        <span className={`gpa-scale-badge grade-bg-${band.colorKey}`}>{band.grade}</span>
                        <div className="gpa-scale-info">
                          <strong>{band.min === 0 ? "Below 40%" : `${band.min}–${band.max}%`}</strong>
                          <small>{band.points} grade pts</small>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="gpa-formula-grid">
                    <div className="gpa-formula-card">
                      <span className="gpa-formula-title">SGPA Formula</span>
                      <div className="gpa-eq">
                        <span className="gpa-eq-lhs">SGPA =</span>
                        <span className="gpa-frac">
                          <span className="gpa-num">Σ (Credits × Grade Point)</span>
                          <span className="gpa-den">Total Non-Audit Credits</span>
                        </span>
                      </div>
                    </div>

                    <div className="gpa-formula-card">
                      <span className="gpa-formula-title">Percentage Conversion</span>
                      <div className="gpa-eq">
                        <span>Percentage = <strong>(CGPA − 0.75) × 10</strong></span>
                      </div>
                    </div>
                  </div>

                  <div className="gpa-excl-row">
                    <span>Excluded from calculation:</span>
                    {["AP", "AF", "IC", "NE", "W"].map((code) => (
                      <span key={code} className="gpa-excl-pill">{code}</span>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>

      {/* Course Options Modal */}
      {modalSubject && modalOutcome && (
        <div
          className="gpa-modal-backdrop"
          onClick={() => {
            setConfirmDelete(false);
            setOptionsModalId(null);
          }}
        >
          <div
            className="gpa-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="course-opt-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="gpa-modal-head">
              <h3 id="course-opt-title">Course Options</h3>
              <button
                type="button"
                className="gpa-more-btn"
                onClick={() => {
                  setConfirmDelete(false);
                  setOptionsModalId(null);
                }}
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>

            <label className="gpa-pop-field">
              <span>Name</span>
              <input
                type="text"
                value={modalSubject.name}
                onChange={(e) => updateSubject(modalSubject.id, { name: e.target.value })}
              />
            </label>

            <div className="gpa-pop-grid-2">
              <label className="gpa-pop-field">
                <span>Credits</span>
                <input
                  type="number"
                  min="0"
                  max="12"
                  step="0.5"
                  value={modalSubject.credits}
                  onChange={(e) => updateSubject(modalSubject.id, { credits: Math.max(0, Number(e.target.value) || 0) })}
                />
              </label>
              <label className="gpa-pop-field">
                <span>Status</span>
                <select
                  value={modalSubject.excludedGrade || (modalSubject.isAudit ? "AP" : "")}
                  onChange={(e) =>
                    updateSubject(modalSubject.id, {
                      excludedGrade: e.target.value,
                      isAudit: e.target.value === "AP" || e.target.value === "AF",
                    })
                  }
                >
                  {EXCLUDED_STATUS_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </label>
            </div>

            <div className="gpa-pop-field">
              <span>Entry mode</span>
              <div className="gpa-pop-seg">
                {modalSubject.hasSEE && (
                  <button
                    type="button"
                    className={modalOutcome.mode === "components" ? "active" : ""}
                    onClick={() => updateSubject(modalSubject.id, { inputMode: "components" })}
                  >
                    MSE/SEE
                  </button>
                )}
                <button
                  type="button"
                  className={modalOutcome.mode === "marks" ? "active" : ""}
                  onClick={() => updateSubject(modalSubject.id, { inputMode: "marks" })}
                >
                  Marks
                </button>
                <button
                  type="button"
                  className={modalOutcome.mode === "points" ? "active" : ""}
                  onClick={() => updateSubject(modalSubject.id, { inputMode: "points" })}
                >
                  Grade Pt
                </button>
              </div>
            </div>

            {modalOutcome.mode === "marks" && (
              <label className="gpa-pop-field">
                <span>Max marks</span>
                <input
                  type="number"
                  min="1"
                  max="200"
                  value={Number(modalSubject.maxMarks) || 100}
                  onChange={(e) =>
                    updateSubject(modalSubject.id, { maxMarks: Math.max(1, Number(e.target.value) || 100) })
                  }
                />
              </label>
            )}

            {modalSubject.hasSEE && modalOutcome.mode === "components" && (
              <>
                <div className="gpa-pop-field">
                  <span>Internal entry style</span>
                  <div className="gpa-pop-seg">
                    <button
                      type="button"
                      className={modalSubject.internalEntryMode !== "combined" ? "active" : ""}
                      onClick={() => updateSubject(modalSubject.id, { internalEntryMode: "separate" })}
                    >
                      MSE + CIA
                    </button>
                    <button
                      type="button"
                      className={modalSubject.internalEntryMode === "combined" ? "active" : ""}
                      onClick={() => updateSubject(modalSubject.id, { internalEntryMode: "combined" })}
                    >
                      Combined (/60)
                    </button>
                  </div>
                </div>

                <div className="gpa-pop-field">
                  <span>Max marks (MSE / CIA / SEE)</span>
                  <div className="gpa-pop-grid-3">
                    <input
                      type="number"
                      min="1"
                      max="200"
                      aria-label="MSE max"
                      value={Number(modalSubject.mseMax) || 40}
                      onChange={(e) => updateSubject(modalSubject.id, { mseMax: Math.max(1, Number(e.target.value) || 40) })}
                    />
                    <input
                      type="number"
                      min="1"
                      max="200"
                      aria-label="Internals max"
                      value={Number(modalSubject.internalsMax) || 40}
                      onChange={(e) => updateSubject(modalSubject.id, { internalsMax: Math.max(1, Number(e.target.value) || 40) })}
                    />
                    <input
                      type="number"
                      min="1"
                      max="200"
                      aria-label="End Sem max"
                      value={Number(modalSubject.seeMax) || 80}
                      onChange={(e) => updateSubject(modalSubject.id, { seeMax: Math.max(1, Number(e.target.value) || 80) })}
                    />
                  </div>
                </div>
              </>
            )}

            <label className="gpa-pop-check">
              <input
                type="checkbox"
                checked={Boolean(modalSubject.hasSEE)}
                onChange={(e) =>
                  updateSubject(modalSubject.id, {
                    hasSEE: e.target.checked,
                    inputMode: e.target.checked ? "components" : "marks",
                  })
                }
              />
              <span>Includes End-Sem exam (MSE + CIA + SEE)</span>
            </label>

            {confirmDelete ? (
              <div className="gpa-confirm-bar" role="alertdialog" aria-label="Confirm course removal">
                <span>Remove <strong>{modalSubject.code || modalSubject.name}</strong>?</span>
                <div className="gpa-confirm-actions">
                  <button type="button" className="gpa-tool-btn" onClick={() => setConfirmDelete(false)}>
                    No
                  </button>
                  <button type="button" className="gpa-pop-danger solid" onClick={() => removeSubject(modalSubject)}>
                    Yes, remove
                  </button>
                </div>
              </div>
            ) : (
              <div className="gpa-modal-actions between">
                <button type="button" className="gpa-pop-danger" onClick={() => setConfirmDelete(true)}>
                  <Trash2 size={14} /> Remove
                </button>
                <button
                  type="button"
                  className="gpa-add-primary"
                  onClick={() => {
                    setConfirmDelete(false);
                    setOptionsModalId(null);
                  }}
                >
                  Done
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Add Course Modal */}
      {addModalOpen && (
        <div className="gpa-modal-backdrop" onClick={() => setAddModalOpen(false)}>
          <form
            className="gpa-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="add-course-title"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleAddCourseSubmit}
          >
            <div className="gpa-modal-head">
              <h3 id="add-course-title">Add Course</h3>
              <button type="button" className="gpa-more-btn" onClick={() => setAddModalOpen(false)} aria-label="Close">
                <X size={18} />
              </button>
            </div>

            <label className="gpa-pop-field">
              <span>Course name</span>
              <input
                ref={addNameRef}
                type="text"
                placeholder="e.g. Data Structures"
                value={newCourse.name}
                onChange={(e) => setNewCourse((p) => ({ ...p, name: e.target.value }))}
              />
            </label>

            <div className="gpa-pop-grid-2">
              <label className="gpa-pop-field">
                <span>Short code (optional)</span>
                <input
                  type="text"
                  placeholder="e.g. DSA"
                  value={newCourse.code}
                  onChange={(e) => setNewCourse((p) => ({ ...p, code: e.target.value }))}
                />
              </label>
              <label className="gpa-pop-field">
                <span>Credits</span>
                <input
                  type="number"
                  min="0.5"
                  max="12"
                  step="0.5"
                  value={newCourse.credits}
                  onChange={(e) => setNewCourse((p) => ({ ...p, credits: e.target.value }))}
                />
              </label>
            </div>

            <label className="gpa-pop-check">
              <input
                type="checkbox"
                checked={newCourse.hasSEE}
                onChange={(e) => setNewCourse((p) => ({ ...p, hasSEE: e.target.checked }))}
              />
              <span>Includes End-Sem exam (MSE + CIA + SEE)</span>
            </label>

            {!newCourse.hasSEE && (
              <label className="gpa-pop-field">
                <span>Total max marks</span>
                <input
                  type="number"
                  min="1"
                  max="200"
                  value={newCourse.maxMarks}
                  onChange={(e) => setNewCourse((p) => ({ ...p, maxMarks: e.target.value }))}
                />
              </label>
            )}

            {newCourseError && <p className="gpa-form-error" role="alert">{newCourseError}</p>}

            <div className="gpa-modal-actions">
              <button type="button" className="gpa-tool-btn" onClick={() => setAddModalOpen(false)}>
                Cancel
              </button>
              <button type="submit" className="gpa-add-primary">
                <Plus size={15} /> Add course
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Suggest Courses Modal */}
      {suggestOpen && (
        <div className="gpa-modal-backdrop" onClick={() => setSuggestOpen(false)}>
          <div
            className="gpa-modal gpa-modal-wide"
            role="dialog"
            aria-modal="true"
            aria-labelledby="suggest-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="gpa-modal-head">
              <h3 id="suggest-title">Suggest Courses for Your Batch</h3>
              <button type="button" className="gpa-more-btn" onClick={() => setSuggestOpen(false)} aria-label="Close">
                <X size={18} />
              </button>
            </div>

            <p className="gpa-modal-desc">
              One course per line for <strong>{fullSelectionLabel}</strong>. Format: <em>Name, Credits, End-Sem (yes/no), Max Marks</em>.
            </p>

            <textarea
              className="gpa-textarea"
              rows={6}
              placeholder={"Data Structures, 4, yes\nDigital Electronics, 3, yes\nIndian Constitution, 1, no, 50"}
              value={suggestText}
              onChange={(e) => setSuggestText(e.target.value)}
            />

            {suggestError && <p className="gpa-form-error" role="alert">{suggestError}</p>}

            <div className="gpa-modal-actions">
              <button type="button" className="gpa-tool-btn" onClick={() => handleSaveSuggested(false)}>
                Save for me
              </button>
              <button type="button" className="gpa-add-primary" onClick={() => handleSaveSuggested(true)}>
                <ExternalLink size={14} /> Save &amp; Share
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div className="gpa-toast" role="status" aria-live="polite">
          <Check size={14} />
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}
