import { useState, useReducer, useEffect, useMemo, useRef, useCallback } from "react";
import {
  Calculator,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Plus,
  Trash2,
  Edit2,
  User,
  ShieldCheck,
  RefreshCw,
  Sliders,
  ChevronDown,
  ChevronUp,
  BookOpen,
  Info,
  Calendar,
  Clock,
  GraduationCap
} from "lucide-react";
import { fetchAttendance, clearAttendanceCache } from "../lib/erpClient";
import {
  calculatePercentage,
  calculateStaticAdvice,
  calculateCalendarProjection,
  computeRemainingClasses,
  matchTimetableHoursForSubject
} from "../lib/attendanceCalculations";
import academicCalendar from "../data/academicCalendar.json";

const ERP_STORAGE_KEYS = [
  "dsu_student_profile",
  "dsu_student_creds",
  "dsu_attendance_last_synced",
  "dsu_attendance_timetable",
  "dsu_attendance_subjects",
  "dsu_attendance_cache",
];

function purgeErpStorage() {
  for (const store of [
    typeof localStorage !== "undefined" ? localStorage : null,
    typeof sessionStorage !== "undefined" ? sessionStorage : null,
  ]) {
    if (!store) continue;
    for (const key of ERP_STORAGE_KEYS) {
      try {
        store.removeItem(key);
      } catch {
        // Ignore storage errors
      }
    }
  }
  clearAttendanceCache();
}

const EMPTY_PROFILE = {
  usn: "",
  studentName: "",
  branch: "",
  semester: "",
  isSaved: false,
};

// Authoritative verified courses from Dayananda Sagar University ERP (GNUMS)
const DEFAULT_DEMO_SUBJECTS = [
  { id: "26EN1101_theory", code: "26EN1101", name: "LINEAR ALGEBRA AND DATA FOUNDATIONS (Theory)", baseName: "LINEAR ALGEBRA AND DATA FOUNDATIONS", slotType: "Theory", conducted: 5, attended: 4, absent: 1, total: 5, percentage: 80.0 },
  { id: "26EN1102_practical", code: "26EN1102", name: "ENGINEERING CHEMISTRY FOR CS CLUSTER (Practical)", baseName: "ENGINEERING CHEMISTRY FOR CS CLUSTER", slotType: "Practical", conducted: 8, attended: 7, absent: 1, total: 8, percentage: 87.5 },
  { id: "26EN1102_theory", code: "26EN1102", name: "ENGINEERING CHEMISTRY FOR CS CLUSTER (Theory)", baseName: "ENGINEERING CHEMISTRY FOR CS CLUSTER", slotType: "Theory", conducted: 16, attended: 10, absent: 6, total: 16, percentage: 62.5 },
  { id: "26EN1105_practical", code: "26EN1105", name: "ENGINEERING GRAPHICS & GENERATIVE DESIGN FOR CS CLUSTER (Practical)", baseName: "ENGINEERING GRAPHICS & GENERATIVE DESIGN FOR CS CLUSTER", slotType: "Practical", conducted: 9, attended: 8, absent: 1, total: 9, percentage: 88.89 },
  { id: "26EN1105_theory", code: "26EN1105", name: "ENGINEERING GRAPHICS & GENERATIVE DESIGN FOR CS CLUSTER (Theory)", baseName: "ENGINEERING GRAPHICS & GENERATIVE DESIGN FOR CS CLUSTER", slotType: "Theory", conducted: 20, attended: 20, absent: 0, total: 20, percentage: 100.0 },
  { id: "26EN1107_practical", code: "26EN1107", name: "ENGINEERING SCIENCE COURSE II FOR CS - INTRODUCTION TO C (Practical)", baseName: "ENGINEERING SCIENCE COURSE II FOR CS - INTRODUCTION TO C", slotType: "Practical", conducted: 1, attended: 1, absent: 0, total: 1, percentage: 100.0 },
  { id: "26EN1111_theory", code: "26EN1111", name: "ENVIRONMENTAL SCIENCE (Theory)", baseName: "ENVIRONMENTAL SCIENCE", slotType: "Theory", conducted: 17, attended: 11, absent: 6, total: 17, percentage: 64.71 },
  { id: "26EN1112_theory", code: "26EN1112", name: "INDIAN CONSTITUTION & LAW (Theory)", baseName: "INDIAN CONSTITUTION & LAW", slotType: "Theory", conducted: 2, attended: 2, absent: 0, total: 2, percentage: 100.0 },
];

const ACTIVE_SEMESTER_KEY = academicCalendar.currentSemesterType || "ODD";
const ACTIVE_SEMESTER =
  academicCalendar.semesters?.[ACTIVE_SEMESTER_KEY] ||
  academicCalendar.semesters?.ODD ||
  {};
const MIN_ATTENDANCE_PCT = Number(academicCalendar.minimumAttendance) || 75;
const CONDONATION_PCT = Number(academicCalendar.condonationThreshold) || 65;

function parseSavedTargetPct(raw) {
  if (raw === null || raw === undefined) return 75;
  const trimmed = String(raw).trim();
  if (!trimmed) return 75;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 60 || num > 95) return 75;
  return Math.round(num);
}

function clampTargetPct(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return 75;
  return Math.min(95, Math.max(60, Math.round(num)));
}

const SLOT_SUFFIX_RE = /\s*\((?:Theory|Practical|Lab|Laboratory|Lecture|Tutorial)\)\s*$/i;

function deriveSubjectBaseName(rawName) {
  const trimmed = String(rawName || "").trim();
  const stripped = trimmed.replace(SLOT_SUFFIX_RE, "").trim();
  return stripped || trimmed;
}

const INITIAL_TRACKER_STATE = {
  subjects: DEFAULT_DEMO_SUBJECTS,
  history: {},
};

function subjectTrackerReducer(state, action) {
  switch (action.type) {
    case "SET_SUBJECTS": {
      return {
        subjects: Array.isArray(action.subjects) ? action.subjects : [],
        history: {},
      };
    }
    case "RESET_DEMO": {
      return {
        subjects: DEFAULT_DEMO_SUBJECTS,
        history: {},
      };
    }
    case "ADJUST_CLASS": {
      const { id, deltaAttended, deltaTotal, deltaNoAttendance } = action;
      const target = state.subjects.find((s) => s.id === id);
      if (!target) return state;

      const curAtt = Number(target.attended) || 0;
      const curTot = Number(target.total ?? target.conducted) || 0;
      const curNoAtt = Math.max(0, Number(target.noAttendance) || 0);

      const newAttended = Math.max(0, curAtt + deltaAttended);
      const newTotal = Math.max(newAttended, curTot + deltaTotal);
      const newNoAtt = Math.max(0, curNoAtt + deltaNoAttendance);
      const newPct = calculatePercentage(newAttended, newTotal);

      return {
        subjects: state.subjects.map((s) =>
          s.id !== id
            ? s
            : {
                ...s,
                attended: newAttended,
                total: newTotal,
                conducted: newTotal,
                absent: Math.max(0, newTotal - newAttended),
                noAttendance: newNoAtt,
                percentage: newPct,
              }
        ),
        history: {
          ...state.history,
          [id]: [
            ...(state.history[id] || []),
            { attended: curAtt, total: curTot, noAttendance: curNoAtt },
          ],
        },
      };
    }
    case "UNDO_ADJUST_CLASS": {
      const { id } = action;
      const subHistory = state.history[id];
      if (!subHistory || subHistory.length === 0) return state;
      const previous = subHistory[subHistory.length - 1];
      const newPct = calculatePercentage(previous.attended, previous.total);

      return {
        subjects: state.subjects.map((s) =>
          s.id !== id
            ? s
            : {
                ...s,
                attended: previous.attended,
                total: previous.total,
                conducted: previous.total,
                absent: Math.max(0, previous.total - previous.attended),
                noAttendance: Math.max(0, Number(previous.noAttendance) || 0),
                percentage: newPct,
              }
        ),
        history: {
          ...state.history,
          [id]: subHistory.slice(0, -1),
        },
      };
    }
    case "SAVE_EDITED_SUBJECT": {
      const { id, updatedFields } = action;
      const nextHistory = { ...state.history };
      delete nextHistory[id];
      return {
        subjects: state.subjects.map((s) =>
          s.id === id ? { ...s, ...updatedFields } : s
        ),
        history: nextHistory,
      };
    }
    case "ADD_SUBJECT": {
      return {
        subjects: [...state.subjects, action.subject],
        history: state.history,
      };
    }
    case "DELETE_SUBJECT": {
      const nextHistory = { ...state.history };
      delete nextHistory[action.id];
      return {
        subjects: state.subjects.filter((s) => s.id !== action.id),
        history: nextHistory,
      };
    }
    default:
      return state;
  }
}

// Default sample weekly class timetable (used only prior to live ERP sign-in)
const DEFAULT_TIMETABLE = {
  academicYear: academicCalendar.academicYear || "2026-2027",
  lastWorkingDay: ACTIVE_SEMESTER.lastWorkingDay || academicCalendar.lastWorkingDay || "2026-12-19",
  semesterEndDate: ACTIVE_SEMESTER.endDate || academicCalendar.semesterEndDate || "2026-12-24",
  totalWeeklyClasses: 20,
  weeklyHoursByCourse: {
    "26EN1101": 3,
    "26EN1102": 4,
    "26EN1105": 4,
    "26EN1107": 3,
    "26EN1110": 3,
    "26EN1111": 2,
    "26EN1112": 1,
  },
  scheduleByDay: {
    Monday: [
      { code: "26EN1101", title: "LINEAR ALGEBRA AND DATA FOUNDATIONS", time: "08:30 AM to 09:30 AM", slotType: "Theory", hours: 1, location: "Classroom - A420", faculty: "Dr. ANUP KUMAR BEHERA" },
      { code: "LIBRARY-HR", title: "LIBRARY-HR", time: "09:30 AM to 10:30 AM", slotType: "Activity", hours: 1, location: "", faculty: "" },
      { code: "26EN1102", title: "ENGINEERING CHEMISTRY FOR CS CLUSTER", time: "11:00 AM to 11:50 AM", slotType: "Theory", hours: 1, location: "Classroom - A420", faculty: "Dr. NINGARAJU.C" },
      { code: "26EN1110", title: "DESIGN STUDIO I: ENGINEERING PROBLEM SOLVING", time: "11:50 AM to 12:40 PM", slotType: "Theory", hours: 1, location: "Classroom - A420", faculty: "Dr. SATHYAMOORTHY B" },
      { code: "OFFICE-HR", title: "OFFICE-HR", time: "12:40 PM to 01:30 PM", slotType: "Activity", hours: 1, location: "", faculty: "" },
      { code: "26EN1110", title: "DESIGN STUDIO I: ENGINEERING PROBLEM SOLVING", time: "03:35 PM to 04:25 PM", slotType: "Theory", hours: 1, location: "Classroom - A420", faculty: "Dr. SATHYAMOORTHY B" },
    ],
    Tuesday: [
      { code: "26EN1105", title: "ENGINEERING GRAPHICS & GENERATIVE DESIGN FOR CS CLUSTER", time: "08:30 AM to 10:30 AM", slotType: "Practical", hours: 2, location: "Laboratory - A405", faculty: "Mr. KARTHIK S B" },
      { code: "26EN1107", title: "ENGINEERING SCIENCE COURSE II FOR CS - INTRODUCTION TO C", time: "11:00 AM to 11:50 AM", slotType: "Theory", hours: 1, location: "Classroom - A420", faculty: "Mr. MAHENDRA" },
      { code: "26EN1101", title: "LINEAR ALGEBRA AND DATA FOUNDATIONS", time: "12:40 PM to 01:30 PM", slotType: "Theory", hours: 1, location: "Classroom - A420", faculty: "Dr. ANUP KUMAR BEHERA" },
      { code: "MENTOR-HR", title: "MENTOR-HR", time: "02:45 PM to 03:35 PM", slotType: "Activity", hours: 1, location: "", faculty: "" },
    ],
    Wednesday: [
      { code: "26EN1105", title: "ENGINEERING GRAPHICS & GENERATIVE DESIGN FOR CS CLUSTER", time: "08:30 AM to 09:30 AM", slotType: "Theory", hours: 1, location: "Classroom - A420", faculty: "Mr. KARTHIK S B" },
      { code: "26EN1107", title: "ENGINEERING SCIENCE COURSE II FOR CS - INTRODUCTION TO C", time: "09:30 AM to 10:30 AM", slotType: "Theory", hours: 1, location: "Classroom - A420", faculty: "Mr. MAHENDRA" },
      { code: "26EN1111", title: "ENVIRONMENTAL SCIENCE", time: "11:50 AM to 12:40 PM", slotType: "Theory", hours: 1, location: "Seminar Hall - A103", faculty: "Mr. IZAAZ F" },
      { code: "26EN1102", title: "ENGINEERING CHEMISTRY FOR CS CLUSTER", time: "02:45 PM to 04:25 PM", slotType: "Practical", hours: 2, location: "Laboratory - A118", faculty: "Dr. NINGARAJU.C" },
    ],
    Thursday: [
      { code: "26EN1111", title: "ENVIRONMENTAL SCIENCE", time: "08:30 AM to 09:30 AM", slotType: "Theory", hours: 1, location: "Seminar Hall - A103", faculty: "Mr. IZAAZ F" },
      { code: "26EN1101", title: "LINEAR ALGEBRA AND DATA FOUNDATIONS", time: "11:50 AM to 12:40 PM", slotType: "Theory", hours: 1, location: "Classroom - A420", faculty: "Dr. ANUP KUMAR BEHERA" },
      { code: "26EN1107", title: "ENGINEERING SCIENCE COURSE II FOR CS - INTRODUCTION TO C", time: "12:40 PM to 01:30 PM", slotType: "Theory", hours: 1, location: "Classroom - A420", faculty: "Mr. MAHENDRA" },
    ],
    Friday: [
      { code: "26EN1110", title: "DESIGN STUDIO I: ENGINEERING PROBLEM SOLVING", time: "08:30 AM to 09:30 AM", slotType: "Theory", hours: 1, location: "Classroom - A343", faculty: "Dr. SATHYAMOORTHY B" },
      { code: "26EN1102", title: "ENGINEERING CHEMISTRY FOR CS CLUSTER", time: "09:30 AM to 10:30 AM", slotType: "Theory", hours: 1, location: "Classroom - A420", faculty: "Dr. NINGARAJU.C" },
      { code: "26EN1105", title: "ENGINEERING GRAPHICS & GENERATIVE DESIGN FOR CS CLUSTER", time: "11:50 AM to 12:40 PM", slotType: "Theory", hours: 1, location: "Classroom - A420", faculty: "Mr. KARTHIK S B" },
      { code: "26EN1112", title: "INDIAN CONSTITUTION & LAW", time: "12:40 PM to 01:30 PM", slotType: "Theory", hours: 1, location: "Classroom - A420", faculty: "Ms. GOWTHAMI B N" },
    ],
    Saturday: [],
  },
};

export default function AttendanceCalculator() {
  // Target percentage (default 75% as per DSU university rules; non-PII preference)
  const [targetPct, setTargetPct] = useState(() => {
    try {
      const saved = localStorage.getItem("dsu_attendance_target");
      return parseSavedTargetPct(saved);
    } catch {
      return 75;
    }
  });

  // Active view: 'tracker' (subject list) or 'quick' (single calculator)
  const [activeTab, setActiveTab] = useState("tracker");

  // In-memory only student profile state (never persisted to storage, never holds password)
  const [profile, setProfile] = useState(EMPTY_PROFILE);
  const activeCredsRef = useRef(null);
  const syncAbortRef = useRef(null);
  const syncSeqRef = useRef(0);

  const [showProfileForm, setShowProfileForm] = useState(true);
  const [profileInput, setProfileInput] = useState({
    usn: "",
    password: "",
  });

  // ERP Sync states
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncError, setSyncError] = useState(null);
  const [syncSuccess, setSyncSuccess] = useState(null);
  const [lastSyncedTime, setLastSyncedTime] = useState(null);

  // Atomic subject list + undo history state (in-memory only, StrictMode-safe)
  const [trackerState, dispatch] = useReducer(subjectTrackerReducer, INITIAL_TRACKER_STATE);
  const { subjects, history } = trackerState;

  // Modal / form states for manual editing
  const [showAddSubject, setShowAddSubject] = useState(false);
  const [editingSubjectId, setEditingSubjectId] = useState(null);
  const [subjectFormError, setSubjectFormError] = useState(null);
  const [subjectForm, setSubjectForm] = useState({
    name: "",
    code: "",
    slotType: "Theory",
    attended: "",
    total: "",
    noAttendance: "0",
  });

  // Uncounted "No Attendance (NA)" classes (excluded from % denominator, shown for complete class clarity)
  const [manualNoAttendance, setManualNoAttendance] = useState(0);
  const [erpPendingCount, setErpPendingCount] = useState(0);

  // Quick scenario calculator state
  const [quickInput, setQuickInput] = useState({ attended: 63, total: 78, noAttendance: 0 });

  // Personalized weekly timetable from DSU ERP (in-memory only)
  const [timetable, setTimetable] = useState(DEFAULT_TIMETABLE);
  const [showTimetable, setShowTimetable] = useState(false);

  // Clear all signed-in ERP state & storage
  const clearSignedInData = useCallback((resetInput = false) => {
    syncSeqRef.current += 1;
    if (syncAbortRef.current) {
      syncAbortRef.current.abort();
      syncAbortRef.current = null;
    }
    activeCredsRef.current = null;
    purgeErpStorage();
    setIsSyncing(false);
    setProfile(EMPTY_PROFILE);
    setLastSyncedTime(null);
    setSyncSuccess(null);
    dispatch({ type: "RESET_DEMO" });
    setTimetable(DEFAULT_TIMETABLE);
    setManualNoAttendance(0);
    setErpPendingCount(0);
    setShowTimetable(false);
    setShowProfileForm(true);
    if (resetInput) {
      setProfileInput({ usn: "", password: "" });
    }
  }, []);

  // R4 Automatic erasure on mount, unmount (navigation away), and reload/close (pagehide/beforeunload)
  useEffect(() => {
    purgeErpStorage();
    const handlePageHide = (event) => {
      activeCredsRef.current = null;
      purgeErpStorage();
      setProfileInput({ usn: "", password: "" });
      if (event?.persisted) {
        clearSignedInData(true);
      }
    };
    const handleBeforeUnload = () => {
      activeCredsRef.current = null;
      purgeErpStorage();
    };
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("beforeunload", handleBeforeUnload);

    return () => {
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("beforeunload", handleBeforeUnload);
      if (syncAbortRef.current) {
        syncAbortRef.current.abort();
        syncAbortRef.current = null;
      }
      activeCredsRef.current = null;
      purgeErpStorage();
    };
  }, [clearSignedInData]);

  // Persist non-PII target percentage preference only
  useEffect(() => {
    try {
      localStorage.setItem("dsu_attendance_target", String(clampTargetPct(targetPct)));
    } catch {
      // Ignore storage errors
    }
  }, [targetPct]);

  // Handle DSU ERP live synchronization
  const handleSyncErp = async (e, customCreds = null) => {
    if (e?.preventDefault) e.preventDefault();
    setSyncError(null);
    setSyncSuccess(null);

    const creds = customCreds || {
      username: profileInput.usn.trim(),
      password: profileInput.password,
    };

    if (!creds.username) {
      setSyncError("Please enter your Student USN / SRN.");
      return;
    }
    if (!String(creds.password || "").trim()) {
      setSyncError("Please enter your DSU ERP portal password.");
      return;
    }

    // R4: Immediately erase prior signed-in student's data before starting a new lookup
    if (!customCreds) {
      clearSignedInData(false);
    } else {
      if (syncAbortRef.current) {
        syncAbortRef.current.abort();
      }
      purgeErpStorage();
    }

    const controller = new AbortController();
    syncAbortRef.current = controller;
    const reqSeq = ++syncSeqRef.current;

    setIsSyncing(true);

    try {
      const result = await fetchAttendance(
        { username: creds.username, password: creds.password },
        { bypassCache: true, timeoutMs: 29000, signal: controller.signal }
      );

      if (reqSeq !== syncSeqRef.current || controller.signal.aborted) {
        return;
      }

      if (!result.success) {
        if (result.errorCode === "ABORTED") {
          return;
        }
        if (!customCreds || result.status === 401) {
          clearSignedInData(false);
        }
        setSyncError(result.error || "Failed to authenticate with DSU ERP. Please check credentials.");
        return;
      }

      // Format subjects from ERP response
      const erpSubjects = (result.subjects || []).map((s) => ({
        id: s.id || `${s.code || "sub"}_${(s.slotType || "theory").toLowerCase()}`,
        code: s.code || "",
        name: s.name || s.baseName || "Subject",
        baseName: s.baseName || deriveSubjectBaseName(s.name || "Subject"),
        slotType: s.slotType || "Theory",
        attended: Number(s.attended) || 0,
        total: Number(s.conducted) || 0,
        conducted: Number(s.conducted) || 0,
        absent: Math.max(0, (Number(s.conducted) || 0) - (Number(s.attended) || 0)),
        noAttendance: Math.max(0, Number(s.noAttendance) || 0),
        pending: Math.max(0, Number(s.pending) || 0),
        percentage: Number(s.percentage) || 0,
      }));

      dispatch({ type: "SET_SUBJECTS", subjects: erpSubjects });
      const sumSubNa = erpSubjects.reduce((acc, s) => acc + (s.noAttendance || 0), 0);
      setManualNoAttendance(Math.max(0, (Number(result.overall?.noAttendance) || 0) - sumSubNa));
      setErpPendingCount(Math.max(0, Number(result.overall?.pending) || 0));

      const studentName = result.studentName || "DSU Student";
      const normalizedUsn = creds.username.trim().toUpperCase();
      const nowStr = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

      // Keep credentials strictly in in-memory ref for in-page Re-sync; never persist or store in profile state
      activeCredsRef.current = { username: normalizedUsn, password: creds.password };
      purgeErpStorage();

      setProfile({
        usn: normalizedUsn,
        studentName,
        branch: "",
        semester: "",
        isSaved: true,
      });
      setLastSyncedTime(nowStr);
      setShowProfileForm(false);
      setProfileInput({ usn: "", password: "" });

      if (result.timetable) {
        setTimetable(result.timetable);
      } else {
        setTimetable(null);
      }

      setSyncSuccess(
        `Successfully synced ${erpSubjects.length} subjects for ${studentName} (${normalizedUsn}) from DSU ERP.`
      );
    } catch (err) {
      if (reqSeq === syncSeqRef.current && !controller.signal.aborted) {
        setSyncError(`Error communicating with DSU ERP: ${err.message}`);
      }
    } finally {
      if (reqSeq === syncSeqRef.current) {
        setIsSyncing(false);
        if (syncAbortRef.current === controller) {
          syncAbortRef.current = null;
        }
      }
    }
  };

  // Disconnect profile, erase credentials, and reset session
  const handleDisconnectProfile = () => {
    setSyncError(null);
    clearSignedInData(true);
  };

  const semesterLastWorkingDay =
    timetable?.lastWorkingDay ||
    ACTIVE_SEMESTER.lastWorkingDay ||
    academicCalendar.lastWorkingDay;

  const futureSlots = useMemo(() => {
    if (!timetable?.scheduleByDay) {
      return typeof timetable?.approxRemainingClasses === "number"
        ? timetable.approxRemainingClasses
        : 0;
    }
    return computeRemainingClasses({
      timetableByDay: timetable.scheduleByDay,
      holidays: academicCalendar.holidays || [],
      saturdayRule: academicCalendar.saturdayRule || "OFF_2ND_4TH",
      semesterEndDate: semesterLastWorkingDay,
      startDate: new Date(),
    });
  }, [timetable, semesterLastWorkingDay]);

  // Overall statistics derived from subjects using authoritative mathematical functions
  const overall = useMemo(() => {
    const hasSubjects = subjects.length > 0;
    const totalConducted = subjects.reduce((sum, s) => sum + Number(s.total ?? s.conducted ?? 0), 0);
    const totalAttended = subjects.reduce((sum, s) => sum + Number(s.attended ?? 0), 0);
    const totalMissed = Math.max(0, totalConducted - totalAttended);
    const subjectNoAttendance = subjects.reduce((sum, s) => sum + Math.max(0, Number(s.noAttendance) || 0), 0);
    const totalNoAttendance = subjectNoAttendance + Math.max(0, Number(manualNoAttendance) || 0);
    const totalPending = hasSubjects
      ? subjects.reduce((sum, s) => sum + Math.max(0, Number(s.pending) || 0), 0) || erpPendingCount
      : 0;
    const totalSlots = totalConducted + totalNoAttendance + totalPending;
    const percentage = calculatePercentage(totalAttended, totalConducted);

    const advice = calculateStaticAdvice(totalAttended, totalConducted, targetPct);

    const calendarProjection = calculateCalendarProjection({
      attended: totalAttended,
      conducted: totalConducted,
      futureSlots,
      targetPct,
    });

    return {
      hasSubjects,
      totalConducted,
      totalAttended,
      totalMissed,
      totalNoAttendance,
      totalPending,
      totalSlots,
      percentage,
      canSkip: advice.canSkip,
      mustAttend: advice.classesNeeded,
      status: advice.status,
      adviceText: advice.adviceText,
      calendarProjection,
    };
  }, [subjects, manualNoAttendance, erpPendingCount, targetPct, futureSlots]);

  // Color helper based on authoritative advice status & percentage distance
  const getStatusColor = (pct, target, status) => {
    const meetsTarget = status !== undefined ? status !== "danger" : pct >= target;
    if (meetsTarget) {
      return {
        text: "var(--att-green)",
        bg: "var(--att-green-bg)",
        border: "var(--att-green-border)",
      };
    }
    if (pct >= target - 5) {
      return {
        text: "var(--att-yellow)",
        bg: "var(--att-yellow-bg)",
        border: "var(--att-yellow-border)",
      };
    }
    return {
      text: "var(--att-red)",
      bg: "var(--att-red-bg)",
      border: "var(--att-red-border)",
    };
  };

  // Interactive +1 attended, +1 missed, +1 No Attendance, and undo simulations
  const adjustClass = (id, deltaAttended, deltaTotal, deltaNoAttendance = 0) => {
    dispatch({ type: "ADJUST_CLASS", id, deltaAttended, deltaTotal, deltaNoAttendance });
  };

  const undoAdjustClass = (id) => {
    dispatch({ type: "UNDO_ADJUST_CLASS", id });
  };

  const closeSubjectModal = () => {
    setShowAddSubject(false);
    setEditingSubjectId(null);
    setSubjectFormError(null);
  };

  // Save new or edited subject
  const handleSaveSubject = (e) => {
    e.preventDefault();
    setSubjectFormError(null);

    const cleanName = subjectForm.name.trim();
    if (!cleanName) {
      setSubjectFormError("Subject title is required.");
      return;
    }

    const attStr = String(subjectForm.attended ?? "").trim();
    const totStr = String(subjectForm.total ?? "").trim();
    const naRaw = String(subjectForm.noAttendance ?? "").trim();
    const naStr = naRaw === "" ? "0" : naRaw;

    if (!/^\d+$/.test(attStr)) {
      setSubjectFormError("Classes attended must be a non-negative whole number.");
      return;
    }
    if (!/^\d+$/.test(totStr)) {
      setSubjectFormError("Total conducted classes must be a non-negative whole number.");
      return;
    }
    if (!/^\d+$/.test(naStr)) {
      setSubjectFormError("No Attendance (NA) count must be a non-negative whole number.");
      return;
    }

    const attended = Number(attStr);
    const total = Number(totStr);
    const noAttendance = Number(naStr);

    if (attended > total) {
      setSubjectFormError("Classes attended cannot exceed total conducted classes.");
      return;
    }

    const percentage = calculatePercentage(attended, total);
    const baseName = deriveSubjectBaseName(cleanName);
    const cleanCode = subjectForm.code.trim().toUpperCase();
    const slotType = subjectForm.slotType || "Theory";

    if (editingSubjectId) {
      const existing = subjects.find((s) => s.id === editingSubjectId);
      const hadSlotSuffix = Boolean(existing?.name && SLOT_SUFFIX_RE.test(existing.name));
      const inputHasSlotSuffix = SLOT_SUFFIX_RE.test(cleanName);
      const displayName = inputHasSlotSuffix
        ? cleanName
        : hadSlotSuffix
          ? `${baseName} (${slotType})`
          : cleanName;

      dispatch({
        type: "SAVE_EDITED_SUBJECT",
        id: editingSubjectId,
        updatedFields: {
          name: displayName,
          baseName,
          code: cleanCode,
          slotType,
          attended,
          total,
          conducted: total,
          absent: total - attended,
          noAttendance,
          percentage,
        },
      });
    } else {
      const newSubject = {
        id: `manual_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        name: cleanName,
        baseName,
        code: cleanCode,
        slotType,
        attended,
        total,
        conducted: total,
        absent: total - attended,
        noAttendance,
        percentage,
      };
      dispatch({ type: "ADD_SUBJECT", subject: newSubject });
    }

    setSubjectForm({ name: "", code: "", slotType: "Theory", attended: "", total: "", noAttendance: "0" });
    closeSubjectModal();
  };

  const handleEditClick = (subject) => {
    setEditingSubjectId(subject.id);
    setSubjectFormError(null);
    setSubjectForm({
      name: subject.baseName || deriveSubjectBaseName(subject.name),
      code: subject.code || "",
      slotType: subject.slotType || "Theory",
      attended: String(subject.attended),
      total: String(subject.total ?? subject.conducted ?? ""),
      noAttendance: String(subject.noAttendance || 0),
    });
    setShowAddSubject(true);
  };

  const handleDeleteSubject = (id) => {
    dispatch({ type: "DELETE_SUBJECT", id });
  };

  // Quick Calculator normalized values & advice
  const normalizedQuick = useMemo(() => {
    const rawAttStr = String(quickInput.attended ?? "").trim();
    const rawTotStr = String(quickInput.total ?? "").trim();
    const rawNaStr = String(quickInput.noAttendance ?? "0").trim();

    const rawAtt = rawAttStr === "" ? 0 : Number(rawAttStr);
    const rawTot = rawTotStr === "" ? 0 : Number(rawTotStr);
    const rawNa = rawNaStr === "" ? 0 : Number(rawNaStr);

    const hasNegative =
      (Number.isFinite(rawAtt) && rawAtt < 0) ||
      (Number.isFinite(rawTot) && rawTot < 0) ||
      (Number.isFinite(rawNa) && rawNa < 0);
    const hasNonInteger =
      (rawAttStr !== "" && (!Number.isFinite(rawAtt) || !Number.isInteger(rawAtt))) ||
      (rawTotStr !== "" && (!Number.isFinite(rawTot) || !Number.isInteger(rawTot))) ||
      (rawNaStr !== "" && (!Number.isFinite(rawNa) || !Number.isInteger(rawNa)));

    const att = Number.isFinite(rawAtt) ? Math.max(0, Math.floor(rawAtt)) : 0;
    const safeTot = Number.isFinite(rawTot) ? Math.max(0, Math.floor(rawTot)) : 0;
    const isClamped = att > safeTot;
    const tot = Math.max(att, safeTot);
    const noAttendance = Number.isFinite(rawNa) ? Math.max(0, Math.floor(rawNa)) : 0;

    let warningMessage = null;
    if (hasNegative) {
      warningMessage = `Negative values are not allowed; using ${att} / ${tot} (${noAttendance} NA) for calculation.`;
    } else if (hasNonInteger) {
      warningMessage = `Values must be whole numbers; using ${att} / ${tot} (${noAttendance} NA) for calculation.`;
    } else if (isClamped) {
      warningMessage = `Note: Attended classes cannot exceed total conducted; using ${att} / ${tot} for calculation.`;
    }

    return {
      att,
      tot,
      noAttendance,
      totalSlots: tot + noAttendance,
      isClamped,
      hasNegative,
      hasNonInteger,
      warningMessage,
    };
  }, [quickInput]);

  const quickAdvice = useMemo(() => {
    return calculateStaticAdvice(normalizedQuick.att, normalizedQuick.tot, targetPct);
  }, [normalizedQuick, targetPct]);

  return (
    <div className="attendance-page">
      {/* Top Banner / Hero */}
      <section className="att-hero">
        <div className="att-hero-content">
          <div className="att-badge-row">
            <span className="att-pill-brand">
              <Calculator size={14} /> DSU Attendance Planner
            </span>
            <span className="att-pill-sub">Live DSU ERP Integration</span>
            <span className="att-pill-sub" style={{ opacity: 0.75 }}>• Multi-Branch Agnostic</span>
          </div>

          <h1>Track, Calculate <i>&amp;</i> Predict DSU Attendance</h1>
          <p>
            Connect directly with your Dayananda Sagar University ERP portal to fetch your live courses,
            calculate safe bunking limits, and simulate your attendance trajectory.
          </p>

          {/* Target Percentage Control Bar */}
          <div className="att-target-bar">
            <div className="att-target-info">
              <Sliders size={18} />
              <div>
                <strong>Target Attendance Requirement</strong>
                <span>DSU standard minimum is {MIN_ATTENDANCE_PCT}% to be eligible for semester-end examinations</span>
              </div>
            </div>
            <div className="att-target-controls">
              <div className="att-preset-chips">
                {[75, 80, 85, 90].map((val) => (
                  <button
                    key={val}
                    className={`att-chip ${targetPct === val ? "active" : ""}`}
                    onClick={() => setTargetPct(clampTargetPct(val))}
                  >
                    {val}%
                  </button>
                ))}
              </div>
              <div className="att-slider-box">
                <input
                  type="range"
                  min="60"
                  max="95"
                  step="1"
                  aria-label="Target attendance percentage"
                  value={targetPct}
                  onChange={(e) => setTargetPct(clampTargetPct(e.target.value))}
                />
                <span className="att-slider-val">{targetPct}%</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Main Container */}
      <div className="att-container">
        {/* Status / Error Alerts */}
        {syncError && (
          <div
            className="att-alert-banner error"
            style={{
              background: "var(--att-red-bg)",
              border: "1px solid var(--att-red-border)",
              color: "var(--att-red)",
              padding: "14px 18px",
              borderRadius: "12px",
              marginBottom: "20px",
              display: "flex",
              alignItems: "center",
              gap: "12px",
            }}
          >
            <AlertTriangle size={20} />
            <div style={{ flex: 1 }}>
              <strong>DSU ERP Connection Notice:</strong> {syncError}
            </div>
            <button
              onClick={() => setSyncError(null)}
              style={{ background: "none", border: "none", color: "inherit", cursor: "pointer", fontSize: "16px" }}
            >
              &times;
            </button>
          </div>
        )}

        {syncSuccess && (
          <div
            className="att-alert-banner success"
            style={{
              background: "var(--att-green-bg)",
              border: "1px solid var(--att-green-border)",
              color: "var(--att-green)",
              padding: "14px 18px",
              borderRadius: "12px",
              marginBottom: "20px",
              display: "flex",
              alignItems: "center",
              gap: "12px",
            }}
          >
            <CheckCircle2 size={20} />
            <div style={{ flex: 1 }}>{syncSuccess}</div>
            <button
              onClick={() => setSyncSuccess(null)}
              style={{ background: "none", border: "none", color: "inherit", cursor: "pointer", fontSize: "16px" }}
            >
              &times;
            </button>
          </div>
        )}

        {/* Student Credentials / DSU ERP Sync Section */}
        <section className="att-card att-profile-card">
          <div className="att-profile-header">
            <div className="att-profile-title">
              <div className="att-profile-icon-wrap">
                <GraduationCap size={22} />
              </div>
              <div>
                <h3>
                  {profile.studentName
                    ? `${profile.studentName}`
                    : "DSU ERP Student Portal"}
                </h3>
                <p>
                  {profile.isSaved
                    ? `Connected as ${profile.usn} • Live synchronization active`
                    : "Enter your Dayananda Sagar University student credentials to pull your live registered subjects."}
                </p>
              </div>
            </div>

            <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
              {profile.isSaved && (
                <button
                  className="primary-button"
                  style={{ padding: "8px 16px", fontSize: "13px", display: "inline-flex", gap: "6px", alignItems: "center" }}
                  onClick={(e) => {
                    if (activeCredsRef.current) {
                      handleSyncErp(e, activeCredsRef.current);
                    } else {
                      setShowProfileForm(true);
                    }
                  }}
                  disabled={isSyncing}
                >
                  <RefreshCw size={13} className={isSyncing ? "animate-spin" : ""} />
                  {isSyncing ? "Syncing..." : "Re-sync ERP"}
                </button>
              )}

              <button
                className="outline-button att-toggle-btn"
                onClick={() => {
                  setShowProfileForm((prev) => {
                    const next = !prev;
                    if (next && profile.isSaved) {
                      setProfileInput({ usn: "", password: "" });
                    }
                    return next;
                  });
                }}
              >
                {profile.isSaved && !showProfileForm ? (
                  <>
                    <Edit2 size={14} /> Edit Credentials
                  </>
                ) : showProfileForm && profile.isSaved ? (
                  <>
                    <ChevronUp size={14} /> Close
                  </>
                ) : (
                  <>
                    <ChevronDown size={14} /> {showProfileForm ? "Hide Form" : "Portal Login"}
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Active Profile Info Pills */}
          {profile.isSaved && !showProfileForm && (
            <div className="att-profile-saved">
              <div className="att-profile-chips">
                <span className="att-profile-chip usn">
                  <User size={13} /> {profile.usn}
                </span>
                {profile.studentName && (
                  <span className="att-profile-chip" style={{ fontWeight: 600 }}>
                    <GraduationCap size={13} /> {profile.studentName}
                  </span>
                )}
                {lastSyncedTime && (
                  <span className="att-profile-chip" style={{ opacity: 0.85 }}>
                    <Clock size={13} /> Synced at {lastSyncedTime}
                  </span>
                )}
                <span className="att-profile-chip status">
                  <ShieldCheck size={13} /> DSU Portal Verified
                </span>
              </div>
              <button className="att-disconnect-btn" onClick={handleDisconnectProfile}>
                Log Out & Erase Data
              </button>
            </div>
          )}

          {/* Profile Form */}
          {showProfileForm && (
            <form onSubmit={handleSyncErp} className="att-profile-form">
              <div className="att-form-row">
                <label className="field">
                  <span>Student USN / SRN * (Username)</span>
                  <input
                    placeholder="Enter your USN / Username (e.g. 26UGENG2182)"
                    value={profileInput.usn}
                    onChange={(e) => setProfileInput({ ...profileInput, usn: e.target.value })}
                    required
                  />
                </label>
                <label className="field">
                  <span>DSU ERP Password *</span>
                  <input
                    type="password"
                    placeholder="Enter your DSU portal password"
                    value={profileInput.password}
                    onChange={(e) => setProfileInput({ ...profileInput, password: e.target.value })}
                    required
                  />
                </label>
              </div>

              <div className="att-form-submit-row">
                <button
                  type="submit"
                  className="att-sync-btn"
                  disabled={isSyncing}
                >
                  <RefreshCw size={16} className={isSyncing ? "animate-spin" : ""} />
                  {isSyncing ? "Connecting to DSU ERP..." : "Sync Live Attendance"}
                </button>
              </div>

              <div className="att-security-note">
                <ShieldCheck size={18} className="att-shield-icon" />
                <p>
                  <strong>End-to-End Encrypted &amp; Privacy First:</strong> Your credentials are sent securely
                  over SSL only to Dayananda Sagar University GNUMS server for verification. They
                  are never saved to permanent storage or shared, and are automatically cleared
                  when you close or leave the site.
                </p>
              </div>
            </form>
          )}
        </section>

        {/* Overall Status Metrics Cards (PesuDash Style) */}
        <section className="att-metrics-grid">
          <div className="att-metric-card main-stat">
            <div className="att-metric-left">
              <span className="att-metric-label">Overall Attendance</span>
              <div className="att-pct-display">
                <span className="att-pct-number">
                  {overall.hasSubjects ? `${overall.percentage.toFixed(1)}%` : "—"}
                </span>
                <span
                  className="att-status-badge"
                  style={
                    overall.hasSubjects
                      ? {
                          backgroundColor: getStatusColor(overall.percentage, targetPct, overall.status).bg,
                          color: getStatusColor(overall.percentage, targetPct, overall.status).text,
                          borderColor: getStatusColor(overall.percentage, targetPct, overall.status).border,
                        }
                      : {
                          backgroundColor: "var(--surface)",
                          color: "var(--muted)",
                          borderColor: "rgba(128, 128, 128, 0.3)",
                        }
                  }
                >
                  {!overall.hasSubjects
                    ? "No Subjects"
                    : overall.status !== "danger"
                    ? "Above Target"
                    : "Below Target"}
                </span>
              </div>
              <p className="att-metric-sub">
                {overall.hasSubjects
                  ? overall.adviceText
                  : "Add subjects or sync with DSU ERP to calculate your attendance."}
              </p>
            </div>
            <div
              className="att-circle-meter"
              style={{
                background: overall.hasSubjects
                  ? `conic-gradient(${getStatusColor(overall.percentage, targetPct, overall.status).text} ${
                      overall.percentage * 3.6
                    }deg, var(--meter-track) 0deg)`
                  : "conic-gradient(var(--meter-track) 0deg, var(--meter-track) 0deg)",
              }}
            >
              <div className="att-circle-inner">
                <strong>{overall.hasSubjects ? `${Math.round(overall.percentage)}%` : "—"}</strong>
                <small>Goal: {targetPct}%</small>
              </div>
            </div>
          </div>

          <div className="att-metric-card">
            <span className="att-metric-label">Classes Attended</span>
            <div className="att-metric-num text-green">
              {overall.totalAttended} <small>/ {overall.totalConducted}</small>
            </div>
            <p className="att-metric-sub">
              {overall.totalMissed} class{overall.totalMissed === 1 ? "" : "es"} missed so far
              {overall.totalNoAttendance > 0
                ? ` • ${overall.totalAttended} / ${overall.totalSlots} total slots (incl. ${overall.totalNoAttendance} NA)`
                : ""}
            </p>
          </div>

          <div className="att-metric-card">
            <span className="att-metric-label">Safe Bunking Buffer</span>
            <div className={`att-metric-num ${overall.canSkip > 0 ? "text-green" : "text-yellow"}`}>
              {overall.canSkip > 0 ? `${overall.canSkip} Classes` : "0 Classes"}
            </div>
            <p className="att-metric-sub">
              {!overall.hasSubjects
                ? "Add subjects to calculate safe bunking limits"
                : overall.canSkip > 0
                ? "Can skip across subjects while staying above target"
                : overall.mustAttend === 0 || !Number.isFinite(overall.mustAttend)
                ? overall.adviceText || "Attendance is tight — attend your next class to stay above target."
                : `Must attend next ${overall.mustAttend} classes to reach ${targetPct}%`}
            </p>
          </div>

          <div className="att-metric-card">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
              <span className="att-metric-label" style={{ marginBottom: 0 }}>No Attendance (NA)</span>
              <div className="att-na-stepper">
                <button
                  type="button"
                  className="att-na-step-btn"
                  aria-label="Decrease No Attendance"
                  title="Decrease overall No Attendance"
                  disabled={manualNoAttendance <= 0}
                  onClick={() => setManualNoAttendance((n) => Math.max(0, n - 1))}
                >
                  −
                </button>
                <button
                  type="button"
                  className="att-na-step-btn"
                  aria-label="Increase No Attendance"
                  title="Add a No Attendance (NA) class from mobile app"
                  onClick={() => setManualNoAttendance((n) => n + 1)}
                >
                  +
                </button>
              </div>
            </div>
            <div className="att-metric-num" style={{ color: "var(--ink)" }}>
              {overall.totalNoAttendance} <small>/ {overall.totalSlots} slots</small>
            </div>
            <p className="att-metric-sub">
              Not counted in % ({overall.totalAttended}/{overall.totalConducted} = {overall.percentage.toFixed(2)}%).
              {overall.totalPending > 0 ? ` Pending: ${overall.totalPending}.` : " Tap + to match DSU app NA count."}
            </p>
          </div>
        </section>

        {/* Academic Calendar Projection Banner */}
        <section
          className="att-card"
          style={{
            marginBottom: "24px",
            padding: "18px 22px",
            borderRadius: "16px",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "16px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
              <div
                style={{
                  width: "42px",
                  height: "42px",
                  borderRadius: "10px",
                  background: "rgba(59, 130, 246, 0.12)",
                  color: "#3b82f6",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Calendar size={22} />
              </div>
              <div>
                <h4 style={{ margin: "0 0 4px", fontSize: "16px", fontWeight: 700 }}>
                  DSU Academic Calendar Outlook ({ACTIVE_SEMESTER.name || `${ACTIVE_SEMESTER_KEY} Semester`})
                </h4>
                <p style={{ margin: 0, fontSize: "13px", color: "var(--muted, #94a3b8)" }}>
                  Last working day: <strong>{ACTIVE_SEMESTER.lastWorkingDay || academicCalendar.lastWorkingDay}</strong> • Semester End: <strong>{ACTIVE_SEMESTER.endDate || academicCalendar.semesterEndDate}</strong> • Standard: {MIN_ATTENDANCE_PCT}% ({CONDONATION_PCT}% condonation)
                </p>
                {timetable ? (
                  <p style={{ margin: "4px 0 0", fontSize: "12px", color: "var(--muted, #94a3b8)", opacity: 0.9 }}>
                    Your Schedule: <strong>{timetable.totalWeeklyClasses ?? 0} classes/week</strong> • <strong>{futureSlots} remaining classes</strong> till {semesterLastWorkingDay}
                  </p>
                ) : profile.isSaved ? (
                  <p style={{ margin: "4px 0 0", fontSize: "12px", color: "var(--att-yellow)" }}>
                    Timetable unavailable from DSU ERP — remaining semester classes could not be calculated.
                  </p>
                ) : null}
              </div>
            </div>

            <div style={{ display: "flex", gap: "12px", alignItems: "center", flexWrap: "wrap" }}>
              {timetable && timetable.scheduleByDay && (
                <button
                  type="button"
                  className="outline-button"
                  style={{
                    fontSize: "12px",
                    padding: "6px 12px",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "6px",
                    borderRadius: "8px",
                  }}
                  onClick={() => setShowTimetable(!showTimetable)}
                >
                  <Calendar size={14} />
                  {showTimetable ? "Hide Weekly Timetable" : "View Weekly Timetable"}
                </button>
              )}
              {(() => {
                const badgeConfig = !overall.hasSubjects
                  ? {
                      bg: "var(--surface)",
                      color: "var(--muted)",
                      border: "rgba(128, 128, 128, 0.3)",
                      label: "No Subjects Added",
                    }
                  : profile.isSaved && !timetable
                  ? {
                      bg: "var(--att-yellow-bg)",
                      color: "var(--att-yellow)",
                      border: "var(--att-yellow-border)",
                      label: "Schedule Unavailable",
                    }
                  : overall.calendarProjection.isCooked
                  ? {
                      bg: "var(--att-red-bg)",
                      color: "var(--att-red)",
                      border: "var(--att-red-border)",
                      label: "⚠️ Attention Required",
                    }
                  : {
                      bg: "var(--att-green-bg)",
                      color: "var(--att-green)",
                      border: "var(--att-green-border)",
                      label: "✓ On Track for Semester End",
                    };
                return (
                  <span
                    style={{
                      padding: "6px 14px",
                      borderRadius: "20px",
                      fontSize: "13px",
                      fontWeight: 600,
                      backgroundColor: badgeConfig.bg,
                      color: badgeConfig.color,
                      border: `1px solid ${badgeConfig.border}`,
                    }}
                  >
                    {badgeConfig.label}
                  </span>
                );
              })()}
            </div>
          </div>

          {/* Collapsible Weekly Timetable View */}
          {showTimetable && timetable?.scheduleByDay && (() => {
            const scheduleEntries = Object.entries(timetable.scheduleByDay).filter(
              ([, slots]) => Array.isArray(slots) && slots.length > 0
            );
            return (
              <div
                style={{
                  marginTop: "18px",
                  paddingTop: "16px",
                  borderTop: "1px solid rgba(128,128,128,0.2)",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px", flexWrap: "wrap", gap: "8px" }}>
                  <h5 style={{ margin: 0, fontSize: "14px", fontWeight: 700, color: "var(--ink)" }}>
                    Personalized Weekly Class Schedule ({timetable.totalWeeklyClasses ?? 0} classes/week)
                  </h5>
                  <span style={{ fontSize: "12px", color: "var(--muted)" }}>
                    Synced from DSU ERP TimeTable Portal
                  </span>
                </div>

                {scheduleEntries.length === 0 ? (
                  <div
                    style={{
                      padding: "16px",
                      textAlign: "center",
                      color: "var(--muted)",
                      fontSize: "13px",
                      background: "var(--surface)",
                      borderRadius: "10px",
                      border: "1px solid rgba(128,128,128,0.18)",
                    }}
                  >
                    No scheduled classes found in your weekly timetable.
                  </div>
                ) : (
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
                      gap: "12px",
                    }}
                  >
                    {scheduleEntries.map(([day, slots]) => {
                      const academicCount = slots.filter(
                        (s) => String(s?.slotType || "").toLowerCase() !== "activity"
                      ).length;
                      const activityCount = slots.length - academicCount;
                      const dayCountSummary = [
                        academicCount > 0 || activityCount === 0
                          ? `${academicCount} ${academicCount === 1 ? "class" : "classes"}`
                          : null,
                        activityCount > 0
                          ? `${activityCount} ${activityCount === 1 ? "activity" : "activities"}`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(", ");

                      return (
                        <div
                          key={day}
                          style={{
                            background: "var(--surface)",
                            border: "1px solid rgba(128,128,128,0.18)",
                            borderRadius: "10px",
                            padding: "10px 12px",
                          }}
                        >
                          <div
                            style={{
                              fontWeight: 700,
                              fontSize: "13px",
                              color: "var(--ink)",
                              marginBottom: "8px",
                              borderBottom: "1px solid rgba(128,128,128,0.15)",
                              paddingBottom: "4px",
                            }}
                          >
                            {day} ({dayCountSummary})
                          </div>
                          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                            {slots.map((slot, idx) => (
                              <div
                                key={idx}
                                style={{
                                  fontSize: "12px",
                                  lineHeight: "1.4",
                                  background: "rgba(128,128,128,0.08)",
                                  border: "1px solid rgba(128,128,128,0.12)",
                                  padding: "6px 8px",
                                  borderRadius: "6px",
                                }}
                              >
                                <div style={{ fontWeight: 600, color: "var(--ink)" }}>
                                  {!slot.code || slot.code === "OTHER" || slot.code === slot.title
                                    ? slot.title || "Class"
                                    : `${slot.code}: ${slot.title || "Class"}`}
                                </div>
                                {slot.location && (
                                  <div style={{ fontSize: "11px", color: "var(--muted)", marginTop: "2px" }}>
                                    📍 {slot.location} {slot.faculty ? `• ${slot.faculty}` : ""}
                                  </div>
                                )}
                                <div style={{ display: "flex", justifyContent: "space-between", marginTop: "3px", color: "var(--muted)", fontSize: "11px" }}>
                                  <span>{slot.time}</span>
                                  <span
                                    style={{
                                      fontWeight: 600,
                                      color:
                                        slot.slotType === "Activity"
                                          ? "var(--att-yellow)"
                                          : slot.slotType === "Practical"
                                          ? "var(--att-green)"
                                          : "var(--ink)",
                                    }}
                                  >
                                    {slot.slotType}
                                  </span>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })()}
        </section>

        {/* View Switcher Tabs */}
        <div className="att-tabs-bar">
          <button
            className={`att-tab-btn ${activeTab === "tracker" ? "active" : ""}`}
            onClick={() => setActiveTab("tracker")}
          >
            <BookOpen size={16} /> Enrolled Subjects ({subjects.length})
          </button>
          <button
            className={`att-tab-btn ${activeTab === "quick" ? "active" : ""}`}
            onClick={() => setActiveTab("quick")}
          >
            <Calculator size={16} /> Quick Scenario Calculator
          </button>
        </div>

        {/* TAB 1: SUBJECT-WISE TRACKER */}
        {activeTab === "tracker" && (
          <div className="att-tracker-view">
            <div className="att-toolbar">
              <div className="att-toolbar-left">
                <h2>Your Course Breakdown</h2>
                <span>
                  Tap <strong>(+1 Attended)</strong>, <strong>(+1 Missed)</strong>, or <strong>(+1 No Att.)</strong> to test what-if scenarios live
                </span>
              </div>
              <div className="att-toolbar-right">
                <button
                  className="primary-button att-add-btn"
                  onClick={() => {
                    setEditingSubjectId(null);
                    setSubjectFormError(null);
                    setSubjectForm({ name: "", code: "", slotType: "Theory", attended: "", total: "", noAttendance: "0" });
                    setShowAddSubject(true);
                  }}
                >
                  <Plus size={16} /> Add Custom Subject
                </button>
              </div>
            </div>

            {/* Modal / Dialog for Add / Edit Subject */}
            {showAddSubject && (
              <div className="att-modal-overlay">
                <div className="att-modal-card">
                  <div className="att-modal-header">
                    <h3>{editingSubjectId ? "Edit Subject" : "Add Subject"}</h3>
                    <button
                      type="button"
                      className="att-close-btn"
                      onClick={closeSubjectModal}
                    >
                      &times;
                    </button>
                  </div>
                  <form onSubmit={handleSaveSubject} noValidate className="att-modal-form">
                    {subjectFormError && (
                      <div
                        role="alert"
                        style={{
                          background: "var(--att-red-bg)",
                          border: "1px solid var(--att-red-border)",
                          color: "var(--att-red)",
                          padding: "10px 12px",
                          borderRadius: "10px",
                          fontSize: "13px",
                          fontWeight: 600,
                        }}
                      >
                        {subjectFormError}
                      </div>
                    )}
                    <label className="field">
                      <span>Subject Title *</span>
                      <input
                        placeholder="e.g. Operating Systems"
                        value={subjectForm.name}
                        onChange={(e) => {
                          setSubjectFormError(null);
                          setSubjectForm({ ...subjectForm, name: e.target.value });
                        }}
                        required
                        autoFocus
                      />
                    </label>
                    <div className="att-form-row">
                      <label className="field">
                        <span>Subject Code</span>
                        <input
                          placeholder="e.g. 26EN1101"
                          value={subjectForm.code}
                          onChange={(e) => {
                            setSubjectFormError(null);
                            setSubjectForm({ ...subjectForm, code: e.target.value });
                          }}
                        />
                      </label>
                      <label className="field">
                        <span>Slot Type</span>
                        <select
                          value={subjectForm.slotType}
                          onChange={(e) => {
                            setSubjectFormError(null);
                            setSubjectForm({ ...subjectForm, slotType: e.target.value });
                          }}
                        >
                          <option value="Theory">Theory</option>
                          <option value="Practical">Practical</option>
                        </select>
                      </label>
                    </div>
                    <div className="att-form-row">
                      <label className="field">
                        <span>Classes Attended</span>
                        <input
                          type="number"
                          min="0"
                          placeholder="e.g. 20"
                          value={subjectForm.attended}
                          onChange={(e) => {
                            setSubjectFormError(null);
                            setSubjectForm({ ...subjectForm, attended: e.target.value });
                          }}
                          required
                        />
                      </label>
                      <label className="field">
                        <span>Total Conducted</span>
                        <input
                          type="number"
                          min="0"
                          placeholder="e.g. 24"
                          value={subjectForm.total}
                          onChange={(e) => {
                            setSubjectFormError(null);
                            setSubjectForm({ ...subjectForm, total: e.target.value });
                          }}
                          required
                        />
                      </label>
                    </div>
                    <label className="field">
                      <span>No Attendance (NA) — Uncounted in %</span>
                      <input
                        type="number"
                        min="0"
                        placeholder="e.g. 0"
                        value={subjectForm.noAttendance}
                        onChange={(e) => {
                          setSubjectFormError(null);
                          setSubjectForm({ ...subjectForm, noAttendance: e.target.value });
                        }}
                      />
                    </label>
                    <div className="att-modal-actions">
                      <button
                        type="button"
                        className="outline-button"
                        onClick={closeSubjectModal}
                      >
                        Cancel
                      </button>
                      <button type="submit" className="primary-button">
                        {editingSubjectId ? "Save Changes" : "Add Subject"}
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            )}

            {/* Subject Cards Grid (PesuDash Style) */}
            <div className="att-cards-grid">
              {subjects.map((sub) => {
                const att = Number(sub.attended) || 0;
                const tot = Number(sub.total ?? sub.conducted) || 0;
                const advice = calculateStaticAdvice(att, tot, targetPct);
                const colors = getStatusColor(advice.pct, targetPct, advice.status);
                const subHistory = history[sub.id] || [];
                const ttMatch = matchTimetableHoursForSubject(sub, timetable);
                const subjectWeeklyHours = ttMatch.weeklyHours;
                const subjectRemaining =
                  subjectWeeklyHours > 0
                    ? Object.keys(ttMatch.matchedSlotsByDay).length > 0
                      ? computeRemainingClasses({
                          timetableByDay: ttMatch.matchedSlotsByDay,
                          holidays: academicCalendar.holidays || [],
                          saturdayRule: academicCalendar.saturdayRule || "OFF_2ND_4TH",
                          semesterEndDate: semesterLastWorkingDay,
                          startDate: new Date(),
                        })
                      : Math.round((subjectWeeklyHours / (timetable?.totalWeeklyClasses || 1)) * futureSlots)
                    : 0;

                return (
                  <article className="att-subject-card" key={sub.id}>
                    <div className="att-card-head">
                      <div
                        className="att-score-badge"
                        style={{
                          backgroundColor: colors.bg,
                          color: colors.text,
                          borderColor: colors.border,
                        }}
                      >
                        <span className="att-score-num">{advice.pct.toFixed(1)}%</span>
                      </div>

                      <div className="att-subject-info">
                        <h4>{sub.name}</h4>
                        <div className="att-sub-meta">
                          {sub.code && <span className="att-code-pill">{sub.code}</span>}
                          {sub.slotType && (
                            <span
                              className="att-code-pill"
                              style={{
                                background: sub.slotType.toLowerCase() === "practical" ? "rgba(168, 85, 247, 0.14)" : "rgba(59, 130, 246, 0.14)",
                                color: "var(--ink)",
                                border: sub.slotType.toLowerCase() === "practical" ? "1px solid rgba(168, 85, 247, 0.35)" : "1px solid rgba(59, 130, 246, 0.35)",
                              }}
                            >
                              {sub.slotType}
                            </span>
                          )}
                          {subjectWeeklyHours > 0 ? (
                            <span
                              className="att-code-pill"
                              style={{
                                background: "var(--att-green-bg)",
                                color: "var(--att-green)",
                                border: "1px solid var(--att-green-border)",
                              }}
                              title="Scheduled classes per week in DSU ERP timetable"
                            >
                              {subjectWeeklyHours} {subjectWeeklyHours === 1 ? "hr/wk" : "hrs/wk"} ({subjectRemaining} left)
                            </span>
                          ) : null}
                          <span className="att-ratio">
                            {att} of {tot} attended
                            {(sub.noAttendance || 0) > 0 ? ` • ${sub.noAttendance} NA (${tot + (sub.noAttendance || 0)} total)` : ""}
                          </span>
                        </div>
                      </div>

                      <div className="att-card-opts">
                        <button
                          className="att-icon-action"
                          onClick={() => handleEditClick(sub)}
                          title="Edit subject"
                        >
                          <Edit2 size={14} />
                        </button>
                        <button
                          className="att-icon-action delete"
                          onClick={() => handleDeleteSubject(sub.id)}
                          title="Delete subject"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>

                    {/* Progress Bar */}
                    <div className="att-progress-track">
                      <div
                        className="att-progress-bar"
                        style={{
                          width: `${Math.min(100, advice.pct)}%`,
                          backgroundColor: colors.text,
                        }}
                      />
                    </div>

                    {/* Dynamic Advice Pill */}
                    <div
                      className="att-advice-box"
                      style={{
                        backgroundColor: colors.bg,
                        color: colors.text,
                        borderColor: colors.border,
                      }}
                    >
                      {advice.status !== "danger" ? (
                        <CheckCircle2 size={15} />
                      ) : advice.pct >= targetPct - 5 ? (
                        <AlertTriangle size={15} />
                      ) : (
                        <XCircle size={15} />
                      )}
                      <span>{advice.adviceText}</span>
                    </div>

                    {/* Interactive +1 / -1 Action Buttons */}
                    <div className="att-quick-actions">
                      <button
                        className="att-btn-plus present"
                        onClick={() => adjustClass(sub.id, 1, 1, 0)}
                        title="Simulate attending next class (+1 attended, +1 conducted)"
                      >
                        +1 Attended
                      </button>
                      <button
                        className="att-btn-plus absent"
                        onClick={() => adjustClass(sub.id, 0, 1, 0)}
                        title="Simulate missing next class (+0 attended, +1 conducted)"
                      >
                        +1 Missed
                      </button>
                      <button
                        className="att-btn-plus na"
                        onClick={() => adjustClass(sub.id, 0, 0, 1)}
                        title="Add No Attendance (NA) class — excluded from percentage"
                      >
                        +1 No Att.
                      </button>
                      <button
                        className="att-btn-undo"
                        onClick={() => undoAdjustClass(sub.id)}
                        title="Undo last simulation"
                        disabled={subHistory.length === 0}
                      >
                        Undo
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>

            {!subjects.length && (
              <div className="att-empty-state">
                <Info size={36} />
                <h3>No subjects registered</h3>
                <p>Sync with DSU ERP or add your subjects to calculate your safe bunking limits.</p>
                <button
                  className="primary-button"
                  onClick={() => setShowProfileForm(true)}
                >
                  <RefreshCw size={15} /> Connect to DSU ERP
                </button>
              </div>
            )}
          </div>
        )}

        {/* TAB 2: QUICK SCENARIO CALCULATOR */}
        {activeTab === "quick" && (
          <div className="att-quick-view">
            <div className="att-card att-quick-card">
              <div className="att-quick-header">
                <h2>Quick Attendance Simulator</h2>
                <p>
                  Test any attendance scenario without modifying your enrolled courses.
                </p>
              </div>

              <div className="att-quick-inputs">
                <label className="field">
                  <span>Classes Attended</span>
                  <input
                    type="number"
                    min="0"
                    value={quickInput.attended}
                    onChange={(e) =>
                      setQuickInput({ ...quickInput, attended: e.target.value })
                    }
                  />
                </label>
                <label className="field">
                  <span>Total Classes Conducted</span>
                  <input
                    type="number"
                    min="0"
                    value={quickInput.total}
                    onChange={(e) =>
                      setQuickInput({ ...quickInput, total: e.target.value })
                    }
                  />
                </label>
                <label className="field">
                  <span>No Attendance (NA)</span>
                  <input
                    type="number"
                    min="0"
                    value={quickInput.noAttendance}
                    onChange={(e) =>
                      setQuickInput({ ...quickInput, noAttendance: e.target.value })
                    }
                  />
                </label>
              </div>

              {/* Quick Result Box */}
              {normalizedQuick.warningMessage && (
                <p role="alert" style={{ fontSize: "12px", color: "var(--att-yellow)", margin: "0 0 12px", fontWeight: 600 }}>
                  {normalizedQuick.warningMessage}
                </p>
              )}
              {(() => {
                const quickColors = getStatusColor(quickAdvice.pct, targetPct, quickAdvice.status);
                const isEligible = quickAdvice.status !== "danger";
                return (
                  <div
                    className="att-quick-result"
                    style={{
                      backgroundColor: quickColors.bg,
                      borderColor: quickColors.border,
                    }}
                  >
                    <div className="att-quick-pct" style={{ color: quickColors.text }}>
                      {quickAdvice.pct.toFixed(1)}%
                    </div>
                    <div className="att-quick-details">
                      <h4>
                        {isEligible ? "Status: Eligible" : "Status: Below Target"}
                      </h4>
                      <p style={{ color: quickColors.text }}>
                        {quickAdvice.adviceText}
                      </p>
                      {normalizedQuick.noAttendance > 0 && (
                        <small style={{ display: "block", marginTop: "4px", color: "var(--muted)", fontWeight: 600 }}>
                          Total slots: {normalizedQuick.totalSlots} ({normalizedQuick.tot} counted + {normalizedQuick.noAttendance} No Attendance excluded from %)
                        </small>
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* What-If Future Projection Table */}
              <div className="att-projections-table">
                <h3>What-If Scenario Projections</h3>
                <div className="att-table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Scenario</th>
                        <th>Attended / Total</th>
                        <th>Projected %</th>
                        <th>Outcome</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[1, 2, 3, 5].map((count) => {
                        const newAtt = normalizedQuick.att + count;
                        const newTot = normalizedQuick.tot + count;
                        const newPct = calculatePercentage(newAtt, newTot);
                        const meets = calculateStaticAdvice(newAtt, newTot, targetPct).status !== "danger";
                        return (
                          <tr key={`attend-${count}`}>
                            <td>Attend next {count} class{count > 1 ? "es" : ""}</td>
                            <td>{newAtt} / {newTot}</td>
                            <td className="text-green font-bold">{newPct.toFixed(1)}%</td>
                            <td>{meets ? "✓ Meets target" : "⚠️ Still short"}</td>
                          </tr>
                        );
                      })}
                      {[1, 2, 3].map((count) => {
                        const newAtt = normalizedQuick.att;
                        const newTot = normalizedQuick.tot + count;
                        const newPct = calculatePercentage(newAtt, newTot);
                        const meets = calculateStaticAdvice(newAtt, newTot, targetPct).status !== "danger";
                        return (
                          <tr key={`miss-${count}`}>
                            <td>Miss next {count} class{count > 1 ? "es" : ""}</td>
                            <td>{newAtt} / {newTot}</td>
                            <td className={meets ? "text-yellow font-bold" : "text-red font-bold"}>
                              {newPct.toFixed(1)}%
                            </td>
                            <td>{meets ? "✓ Still safe" : "🚨 Drops below"}</td>
                          </tr>
                        );
                      })}
                      <tr>
                        <td>No Attendance (+1 NA)</td>
                        <td>
                          {normalizedQuick.att} / {normalizedQuick.tot} ({normalizedQuick.totalSlots + 1} total)
                        </td>
                        <td className="font-bold" style={{ color: "var(--ink)" }}>
                          {quickAdvice.pct.toFixed(1)}%
                        </td>
                        <td>ℹ️ Not counted in %</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
