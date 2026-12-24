/**
 * src/data/gpaCurriculum.js
 *
 * Thin loader over src/data/gpaCurriculum.json.
 * Append new branches, years, semesters, or courses in gpaCurriculum.json directly.
 */

import schema from "./gpaCurriculum.json" with { type: "json" };

export const GPA_STORAGE_KEY = "dsu_gpa_calculator_v5";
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

export function isSelectionComplete(selection) {
  return Boolean(
    selection?.branch &&
    selection?.year &&
    selection?.semester &&
    selection?.cycle
  );
}

export function getCurriculumKey({ branch, year, semester, cycle }) {
  return `${branch || ""}|${year || ""}|${semester || ""}|${cycle || ""}`;
}

export function getSeededCurriculum(selection) {
  if (!isSelectionComplete(selection)) return null;
  return schema.curricula[getCurriculumKey(selection)] || null;
}

export function getSeededShortcuts() {
  return Object.entries(schema.curricula).map(([key, meta]) => {
    const [branch, year, semester, cycle] = key.split("|");
    return {
      key,
      title: meta.title,
      selection: { branch, year, semester, cycle },
      courseCount: meta.courses?.length || 0,
    };
  });
}

/**
 * Instantiates blank, un-scored course rows from the JSON schema.
 * Never pre-fills fake student marks.
 */
export function cloneCurriculumSubjects(selection) {
  const seed = getSeededCurriculum(selection);
  if (!seed) return null;
  return seed.courses.map((course) => ({
    id: course.id,
    code: course.code || "",
    name: course.name,
    credits: Number(course.credits) || 0,
    hasSEE: Boolean(course.hasSEE),
    inputMode: course.hasSEE ? "components" : "marks",
    marks: "",
    maxMarks: Number(course.maxMarks) || 100,
    gradePoint: "",
    mse: "",
    mseMax: DEFAULT_COMPONENT_MAX.mseMax,
    internals: "",
    internalsMax: DEFAULT_COMPONENT_MAX.internalsMax,
    seePredicted: "",
    seeMax: DEFAULT_COMPONENT_MAX.seeMax,
    isAudit: false,
    excludedGrade: "",
  }));
}

export const DEFAULT_COMPLETED_SEMESTERS = [];
