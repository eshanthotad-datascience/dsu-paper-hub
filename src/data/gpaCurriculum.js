/**
 * src/data/gpaCurriculum.js
 *
 * Thin loader over src/data/gpaCurriculum.json (EaseGPA-aligned DSU curriculum).
 * Supports cycle-based lookup for Sem 1-2 and branch-based lookup for Sem 3-8.
 */

import schema from "./gpaCurriculum.json" with { type: "json" };

export const GPA_STORAGE_KEY = "dsu_gpa_calculator_v6";
export const REPO_ISSUES_URL =
  "https://github.com/eshanthotad-datascience/dsu-paper-hub/issues/new";

export const DSU_GRADE_SCALE = schema.gradeScale;
export const EXCLUDED_STATUS_OPTIONS = schema.excludedStatuses;
export const EXCLUDED_GRADES = new Set(
  schema.excludedStatuses.map((o) => o.value).filter(Boolean)
);

export const WEIGHTAGE_PRESETS = schema.weightagePresets;
export const WHAT_IF_SCENARIOS = schema.whatIfScenarios;
export const DEFAULT_COMPONENT_MAX = schema.defaultComponentMax;

export const BRANCH_OPTIONS = schema.branches;
export const YEAR_OPTIONS = schema.years;
export const SEMESTER_OPTIONS = schema.semesters;
export const CYCLE_OPTIONS = schema.cycles;
export const DEFAULT_SELECTION = schema.defaultSelection;

export function getYearForSemester(semester) {
  const num = parseInt(semester, 10);
  if (!Number.isFinite(num) || num < 1) return "";
  return String(Math.min(4, Math.ceil(num / 2)));
}

export function isCycleSemester(semester) {
  return semester === "1" || semester === "2";
}

export function isSelectionComplete(selection) {
  if (!selection?.semester) return false;
  if (isCycleSemester(selection.semester)) {
    return selection.cycle === "chemistry" || selection.cycle === "physics";
  }
  return Boolean(selection.branch);
}

export function getCurriculumKey(selection = {}) {
  const sem = selection.semester || "";
  const year = selection.year || getYearForSemester(sem);
  if (isCycleSemester(sem)) {
    const cycle = selection.cycle || "";
    return `*|${year}|${sem}|${cycle}`;
  }
  const branch = selection.branch || "";
  const cycle = selection.cycle || "regular";
  return `${branch}|${year}|${sem}|${cycle}`;
}

export function getSeededCurriculum(selection) {
  if (!isSelectionComplete(selection)) return null;
  const direct = schema.curricula[getCurriculumKey(selection)];
  if (direct) return direct;

  // Fallback for branch semesters if user picked non-regular cycle
  if (!isCycleSemester(selection.semester)) {
    const year = getYearForSemester(selection.semester);
    return schema.curricula[`${selection.branch}|${year}|${selection.semester}|regular`] || null;
  }
  return null;
}

export function getSeededShortcuts() {
  return Object.entries(schema.curricula).map(([key, meta]) => {
    const [branch, year, semester, cycle] = key.split("|");
    return {
      key,
      title: meta.title,
      selection: {
        branch: branch === "*" ? "" : branch,
        year,
        semester,
        cycle,
      },
      courseCount: meta.courses?.length || 0,
      totalCredits: (meta.courses || []).reduce((sum, c) => sum + (Number(c.credits) || 0), 0),
    };
  });
}

/**
 * Instantiates blank, un-scored course rows from the JSON schema with
 * exact per-course EaseGPA weightages and module metadata.
 * Never pre-fills fake student marks.
 */
export function cloneCurriculumSubjects(selection) {
  const seed = getSeededCurriculum(selection);
  if (!seed) return null;
  return seed.courses.map((course) => {
    const mseScale = Number.isFinite(Number(course.mseScale))
      ? Number(course.mseScale)
      : DEFAULT_COMPONENT_MAX.mseScale;
    const internalsScale = Number.isFinite(Number(course.ciaScale))
      ? Number(course.ciaScale)
      : Math.max(0, 60 - mseScale);
    const seeScale = Number.isFinite(Number(course.seeScale))
      ? Number(course.seeScale)
      : DEFAULT_COMPONENT_MAX.seeScale;

    return {
      id: course.id,
      code: course.code || "",
      name: course.name,
      credits: Number(course.credits) || 0,
      hasSEE: Boolean(course.hasSEE),
      inputMode: course.hasSEE ? "components" : "marks",
      internalEntryMode: "separate",
      marks: "",
      maxMarks: Number(course.maxMarks) || 100,
      gradePoint: "",
      mse: "",
      mseMax: Number(course.maxMSE) || DEFAULT_COMPONENT_MAX.mseMax,
      mseScale,
      internals: "",
      internalsMax: Number(course.maxCIA) || DEFAULT_COMPONENT_MAX.internalsMax,
      internalsScale,
      combinedInternals: "",
      seePredicted: "",
      seeMax: Number(course.seeMax) || DEFAULT_COMPONENT_MAX.seeMax,
      seeScale,
      modules: Number(course.modules) || DEFAULT_COMPONENT_MAX.modules,
      marksPerModule: Number(course.marksPerModule) || DEFAULT_COMPONENT_MAX.marksPerModule,
      targetGrade: "",
      isAudit: false,
      excludedGrade: "",
      seeLocked: false,
    };
  });
}

export const DEFAULT_COMPLETED_SEMESTERS = [];
