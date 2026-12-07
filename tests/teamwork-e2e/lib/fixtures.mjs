export const VALID_PDF_BYTES = Buffer.from(
  '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n',
  'utf8',
);

// Minimal valid 1x1 transparent PNG
export const VALID_PNG_BYTES = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

export function createBaseTimetable(semesterType = 'ODD') {
  return {
    scheduleByDay: {
      Monday: [
        {
          code: '26EN1101',
          title: 'LINEAR ALGEBRA AND DATA FOUNDATIONS',
          time: '08:30 AM to 09:30 AM',
          slotType: 'Theory',
          hours: 1,
          location: 'Classroom - A420',
          faculty: 'Dr. ANUP KUMAR BEHERA',
        },
        {
          code: 'LIBRARY-HR',
          title: 'LIBRARY-HR',
          time: '09:30 AM to 10:30 AM',
          slotType: 'Activity',
          hours: 1,
          location: '',
          faculty: '',
        },
        {
          code: '26EN1102',
          title: 'ENGINEERING CHEMISTRY FOR CS CLUSTER',
          time: '11:00 AM to 11:50 AM',
          slotType: 'Theory',
          hours: 1,
          location: 'Classroom - A420',
          faculty: 'Dr. NINGARAJU.C',
        },
        {
          code: 'OFFICE-HR',
          title: 'OFFICE-HR',
          time: '12:40 PM to 01:30 PM',
          slotType: 'Activity',
          hours: 1,
          location: '',
          faculty: '',
        },
      ],
      Tuesday: [
        {
          code: '26EN1105',
          title: 'ENGINEERING GRAPHICS & GENERATIVE DESIGN',
          time: '08:30 AM to 10:30 AM',
          slotType: 'Practical',
          hours: 2,
          location: 'Laboratory - A405',
          faculty: 'Mr. KARTHIK S B',
        },
        {
          code: 'MENTOR-HR',
          title: 'MENTOR-HR',
          time: '02:45 PM to 03:35 PM',
          slotType: 'Activity',
          hours: 1,
          location: '',
          faculty: '',
        },
        {
          code: 'CLUB-OTHER',
          title: 'OTHER',
          time: '03:35 PM to 04:25 PM',
          slotType: 'OTHER',
          hours: 1,
          location: 'Auditorium',
          faculty: 'Faculty Coordinator',
        },
      ],
      Wednesday: [
        {
          code: '26EN1107',
          title: 'ENGINEERING SCIENCE COURSE II - INTRODUCTION TO C',
          time: '09:30 AM to 10:30 AM',
          slotType: 'Theory',
          hours: 1,
          location: 'Classroom - A420',
          faculty: 'Mr. MAHENDRA',
        },
      ],
    },
    weeklyHoursByCourse: {
      '26EN1101': 4,
      '26EN1102': 4,
      '26EN1105': 4,
      '26EN1107': 4,
    },
    weeklyHoursBySlot: { Theory: 14, Practical: 6, Activity: 3, OTHER: 1 },
    weeklyHoursByDay: { Monday: 4, Tuesday: 4, Wednesday: 1 },
    totalWeeklyClasses: 20,
    approxRemainingClasses: 40,
    semesterType,
    lastWorkingDay: semesterType === 'EVEN' ? '2026-05-23' : '2026-12-19',
    semesterEndDate: semesterType === 'EVEN' ? '2026-05-30' : '2026-12-24',
    academicYear: '2026',
  };
}

export function createAttendancePayload(overrides = {}) {
  const semesterType = overrides.semesterType || 'ODD';
  const base = {
    success: true,
    authenticated: true,
    message: 'Attendance synced successfully',
    studentName: 'ADARSH VIDYADHAR SATWAR',
    usn: '26UGENG2233',
    overall: {
      conducted: 80,
      attended: 64,
      absent: 16,
      noAttendance: 2,
      pending: 1,
      totalSlots: 83,
      percentage: 80.0,
    },
    subjects: [
      {
        id: '26EN1101_theory',
        code: '26EN1101',
        name: 'LINEAR ALGEBRA AND DATA FOUNDATIONS (Theory)',
        baseName: 'LINEAR ALGEBRA AND DATA FOUNDATIONS',
        slotType: 'Theory',
        conducted: 35,
        attended: 28,
        absent: 7,
        noAttendance: 1,
        pending: 0,
        percentage: 80.0,
      },
      {
        id: '26EN1102_theory',
        code: '26EN1102',
        name: 'ENGINEERING CHEMISTRY FOR CS CLUSTER (Theory)',
        baseName: 'ENGINEERING CHEMISTRY FOR CS CLUSTER',
        slotType: 'Theory',
        conducted: 25,
        attended: 20,
        absent: 5,
        noAttendance: 1,
        pending: 1,
        percentage: 80.0,
      },
      {
        id: '26EN1105_practical',
        code: '26EN1105',
        name: 'ENGINEERING GRAPHICS & GENERATIVE DESIGN (Practical)',
        baseName: 'ENGINEERING GRAPHICS & GENERATIVE DESIGN',
        slotType: 'Practical',
        conducted: 20,
        attended: 16,
        absent: 4,
        noAttendance: 0,
        pending: 0,
        percentage: 80.0,
      },
    ],
    timetable: createBaseTimetable(semesterType),
    semester: {
      type: semesterType,
      startDate: semesterType === 'EVEN' ? '2026-01-19' : '2026-08-17',
      lastWorkingDay: semesterType === 'EVEN' ? '2026-05-23' : '2026-12-19',
      endDate: semesterType === 'EVEN' ? '2026-05-30' : '2026-12-24',
    },
    fetchedAt: '2026-12-07T04:00:00.000Z',
  };

  return { ...base, ...overrides };
}

export function createEvenSemesterPayload() {
  return createAttendancePayload({ semesterType: 'EVEN' });
}

export function createZeroConductedPayload() {
  return createAttendancePayload({
    overall: {
      conducted: 0,
      attended: 0,
      absent: 0,
      noAttendance: 5,
      pending: 0,
      totalSlots: 5,
      percentage: 0,
    },
    subjects: [
      {
        id: '26EN1199_theory',
        code: '26EN1199',
        name: 'ORIENTATION & SEMINAR (Theory)',
        baseName: 'ORIENTATION & SEMINAR',
        slotType: 'Theory',
        conducted: 0,
        attended: 0,
        absent: 0,
        noAttendance: 5,
        pending: 0,
        percentage: 0,
      },
    ],
  });
}

export function createSpecialCharsPayload() {
  const longName =
    'ADVANCED DATA STRUCTURES, ALGORITHMS & DISTRIBUTED SYSTEMS / COMPUTING FUNDAMENTALS FOR ENGINEERING HONORS TRACK';
  return createAttendancePayload({
    subjects: [
      {
        id: '26CS301_theory',
        code: '26CS301',
        name: `${longName} (Theory)`,
        baseName: longName,
        slotType: 'Theory',
        conducted: 20,
        attended: 16,
        absent: 4,
        noAttendance: 0,
        pending: 0,
        percentage: 80.0,
      },
    ],
    timetable: {
      ...createBaseTimetable('ODD'),
      scheduleByDay: {
        Monday: [
          {
            code: '26CS301',
            title: longName,
            time: '08:30 AM to 09:30 AM',
            slotType: 'Theory',
            hours: 1,
            location: 'Hall & Lab / A-420',
            faculty: 'Dr. A. R. Rao & Prof. B. K.',
          },
        ],
      },
    },
  });
}

export function createEmptyTimetablePayload() {
  return createAttendancePayload({
    timetable: {
      scheduleByDay: {},
      weeklyHoursByCourse: {},
      weeklyHoursBySlot: {},
      weeklyHoursByDay: {},
      totalWeeklyClasses: 0,
      approxRemainingClasses: 0,
      semesterType: 'ODD',
      lastWorkingDay: '2026-12-19',
      semesterEndDate: '2026-12-24',
      academicYear: '2026',
    },
  });
}

export function createMockPapers(total = 1250) {
  const rows = [];
  for (let i = 0; i < total; i += 1) {
    const idx = i + 1;
    const driveId = `mockDriveId_${String(idx).padStart(4, '0')}`;
    const isSpecial = idx === 1;
    rows.push({
      id: `supa-mock-${idx}`,
      branch: idx % 3 === 0 ? 'Artificial Intelligence & Machine Learning (AIML)' : 'Computer Science & Engineering (CSE)',
      year: ((idx - 1) % 4) + 1,
      semester: ((idx - 1) % 8) + 1,
      exam_year: 2024 - (idx % 3),
      title: isSpecial ? 'Paginated Supabase Sentinel Course' : `Mocked Paper Subject ${idx}`,
      subject_code: isSpecial ? 'SUPAPAGE999' : `MOCK${String(idx).padStart(4, '0')}`,
      exam_type: idx % 2 === 0 ? 'Mid Semester' : 'End Semester',
      drive_file_id: driveId,
      file_url: `https://drive.google.com/file/d/${driveId}/view`,
      created_at: new Date(Date.UTC(2026, 11, 1, 0, 0, total - i)).toISOString(),
    });
  }
  return rows;
}
