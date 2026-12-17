/**
 * Semester overall percentage — independent from plan progress (StudentPlanSheet).
 * Silver: ½ hifz = full hifz slot; Gold: 1 hifz = full hifz slot; excess can exceed 100%.
 */

import { generateAcademicWeeks, generateWeekDaySlots } from "@/lib/calendar-generator";
import type { AcademicCalendar, ActiveSemester, SemesterDayRef } from "@/lib/academic-context";
import { holidayDateStrings } from "@/lib/semester-holidays";
import { isoDateToDayKey } from "@/lib/operational-date";
import type { DayEntry, GradesStore, HifzValue, Student } from "@/lib/mock-data";
import { DAYS, weekPercentage, compensationPoints, isHifzChecked, type WeekRecord } from "@/lib/mock-data";

export interface DailyGradeWeights {
  attendance_present: number;
  attendance_late: number;
  attendance_excused: number;
  hifz_half: number;
  hifz_one: number;
  hifz_two: number;
  /** Full hifz denominator for silver (½ = 100%). */
  hifz_silver_full: number;
  /** Full hifz denominator for gold (1 = 100%). */
  hifz_gold_full: number;
  rabt_pass: number;
  rabt_fail: number;
  muraja_pass: number;
  muraja_fail: number;
  talqeen_wajib: number;
}

export const DEFAULT_DAILY_GRADE_WEIGHTS: DailyGradeWeights = {
  attendance_present: 15,
  attendance_late: 10,
  attendance_excused: 5,
  hifz_half: 15,
  hifz_one: 20,
  hifz_two: 25,
  hifz_silver_full: 15,
  hifz_gold_full: 20,
  rabt_pass: 15,
  rabt_fail: 5,
  muraja_pass: 15,
  muraja_fail: 5,
  talqeen_wajib: 15,
};

export type { SemesterDayRef } from "@/lib/academic-context";

export interface DayScoreBreakdown {
  earned: number;
  max: number;
}

export interface WeekScore extends DayScoreBreakdown {
  recorded: boolean;
}

const EMPTY_DAY: DayEntry = {
  attendance: "",
  hifz: "",
  rabt: "",
  muraja: "",
  wajib: false,
};

export function hifzPoints(hifz: HifzValue, weights: DailyGradeWeights): number {
  if (hifz === "half") return weights.hifz_half;
  if (hifz === "one") return weights.hifz_one;
  if (hifz === "two") return weights.hifz_two;
  return 0;
}

export function hifzFullMax(levelType: Student["levelType"], weights: DailyGradeWeights): number {
  return levelType === "gold" ? weights.hifz_gold_full : weights.hifz_silver_full;
}

export function attendancePoints(att: DayEntry["attendance"], weights: DailyGradeWeights): number {
  if (att === "present") return weights.attendance_present;
  if (att === "late") return weights.attendance_late;
  if (att === "excused") return weights.attendance_excused;
  return 0;
}

export function attendanceMax(weights: DailyGradeWeights): number {
  return weights.attendance_present;
}

export function dayScoreBreakdown(
  entry: DayEntry | undefined,
  levelType: Student["levelType"],
  isTalqeen: boolean,
  weights: DailyGradeWeights = DEFAULT_DAILY_GRADE_WEIGHTS,
): DayScoreBreakdown {
  const d = entry ?? EMPTY_DAY;
  const attEarned = attendancePoints(d.attendance, weights);
  const attMax = attendanceMax(weights);

  if (isTalqeen) {
    const wajibEarned = d.wajib ? weights.talqeen_wajib : 0;
    return { earned: attEarned + wajibEarned, max: attMax + weights.talqeen_wajib };
  }

  const hifzMax = hifzFullMax(levelType, weights);
  const hifzEarned = isHifzChecked(d.hifz) ? hifzMax : 0;
  const rabtEarned = d.rabt === "pass" ? weights.rabt_pass : d.rabt === "fail" ? weights.rabt_fail : 0;
  const rabtMax = weights.rabt_pass;
  const murEarned = d.muraja === "pass" ? weights.muraja_pass : d.muraja === "fail" ? weights.muraja_fail : 0;
  const murMax = weights.muraja_pass;

  return {
    earned: attEarned + hifzEarned + rabtEarned + murEarned,
    max: attMax + hifzMax + rabtMax + murMax,
  };
}

function semesterInput(semester: ActiveSemester) {
  return {
    startDate: semester.start_date,
    weeksCount: semester.weeks_count,
    workingDays: semester.working_days,
    excludedDates: holidayDateStrings(semester.excluded_dates),
  };
}

function calendarWeekDays(calendar: Pick<AcademicCalendar, "semester" | "operationalDate">, week: number) {
  const semester = calendar.semester;
  if (!semester?.start_date || week < 1 || week > semester.weeks_count) return { working: [], elapsed: [] };
  const working = generateWeekDaySlots(semesterInput(semester), week).filter((day) => day.isWorking);
  return { working, elapsed: working.filter((day) => day.iso <= calendar.operationalDate) };
}

function periodWeekScore(
  week: WeekRecord | undefined,
  workingDayCount: number,
  elapsedDayKeys: string[],
  levelType: Student["levelType"],
  isTalqeen: boolean,
  weights: DailyGradeWeights,
): WeekScore {
  let earned = 0;
  let max = 0;
  let recorded = false;
  for (const key of elapsedDayKeys) {
    const entry = week?.days?.[key];
    const part = dayScoreBreakdown(entry, levelType, isTalqeen, weights);
    earned += part.earned;
    max += part.max;
    if (entry) {
      recorded ||= Boolean(
        entry.attendance ||
        (isTalqeen ? entry.wajib : isHifzChecked(entry.hifz) || entry.rabt || entry.muraja),
      );
    }
  }
  if (!isTalqeen && week && elapsedDayKeys.length) {
    // Undated legacy bonuses can be attributed only once the working week has elapsed.
    const hasDaily = Object.values(week.days ?? {}).some((day) => day?.compensationFaces !== undefined);
    const faces = hasDaily
      ? elapsedDayKeys.reduce((sum, key) => sum + (week.days?.[key]?.compensationFaces ?? 0), 0)
      : elapsedDayKeys.length === workingDayCount ? week.compensationFaces ?? 0 : 0;
    earned += compensationPoints(faces, levelType);
    recorded ||= faces > 0;
  }
  return { earned, max, recorded };
}

/** Elapsed working days in the active semester up to calendar operational date. */
export function getElapsedSemesterDays(calendar: AcademicCalendar): SemesterDayRef[] {
  const sem = calendar.semester;
  if (!sem?.start_date) return [];

  const weeks = generateAcademicWeeks({
    startDate: sem.start_date,
    weeksCount: sem.weeks_count,
    workingDays: sem.working_days,
    excludedDates: holidayDateStrings(sem.excluded_dates),
  });

  const cap = calendar.operationalDate;
  const out: SemesterDayRef[] = [];

  for (const w of weeks) {
    for (const iso of w.workingDayDates) {
      if (iso > cap) continue;
      out.push({
        iso,
        weekNumber: w.weekNumber,
        dayKey: isoDateToDayKey(iso),
      });
    }
  }

  return out;
}

/** Map «weekNumber:dayKey» → ISO date for every working day in the semester. */
export function getSemesterDayDateMap(calendar: AcademicCalendar): Map<string, string> {
  const sem = calendar.semester;
  if (!sem?.start_date) return new Map();

  const weeks = generateAcademicWeeks({
    startDate: sem.start_date,
    weeksCount: sem.weeks_count,
    workingDays: sem.working_days,
    excludedDates: holidayDateStrings(sem.excluded_dates),
  });

  const map = new Map<string, string>();
  for (const w of weeks) {
    for (const iso of w.workingDayDates) {
      map.set(`${w.weekNumber}:${isoDateToDayKey(iso)}`, iso);
    }
  }
  return map;
}

/** Total working days in the full semester calendar. */
export function getTotalSemesterWorkingDays(calendar: AcademicCalendar): number {
  const sem = calendar.semester;
  if (!sem?.start_date) return 0;

  const weeks = generateAcademicWeeks({
    startDate: sem.start_date,
    weeksCount: sem.weeks_count,
    workingDays: sem.working_days,
    excludedDates: holidayDateStrings(sem.excluded_dates),
  });

  return weeks.reduce((n, w) => n + w.workingDayDates.length, 0);
}

/** % of semester timeline elapsed (working days passed ÷ total). */
export function semesterTimeProgressPercent(calendar: AcademicCalendar): number {
  const total = getTotalSemesterWorkingDays(calendar);
  if (total <= 0) return 0;
  const elapsed = getElapsedSemesterDays(calendar).length;
  return Math.round((elapsed / total) * 1000) / 10;
}

function dayAttendanceDone(d: DayEntry): boolean {
  return d.attendance === "present" || d.attendance === "late" || d.attendance === "excused";
}

/** A working day is fully achieved when all required fields for that day are complete. */
export function isDayFullyComplete(
  entry: DayEntry | undefined,
  isTalqeen: boolean,
): boolean {
  const d = entry ?? EMPTY_DAY;
  if (isTalqeen) return dayAttendanceDone(d) && d.wajib === true;
  return dayAttendanceDone(d) && isHifzChecked(d.hifz) && d.rabt === "pass" && d.muraja === "pass";
}

export interface SemesterDayCompletionReport {
  overall: number;
  componentAverage: number;
  components: ComponentPercentages;
  expectedProgress: number;
  completedDays: number;
  elapsedDays: number;
  totalDays: number;
  dayCounts: SemesterDayCountBreakdown;
}

export interface SemesterDayCountBreakdown {
  presentDays: number;
  absentDays: number;
  lateDays: number;
  excusedDays: number;
  hifzDays: number;
  rabtPassDays: number;
  murajaPassDays: number;
  wajibDays: number;
}

/**
 * Portal progress: actual = completed days ÷ total semester days;
 * expected = elapsed days ÷ total semester days.
 * Each component counts how many elapsed working days achieved that part.
 */
export function semesterDayCompletionReport(
  studentId: string,
  isTalqeen: boolean,
  grades: GradesStore,
  calendar: AcademicCalendar,
): SemesterDayCompletionReport {
  const totalDays = getTotalSemesterWorkingDays(calendar);
  const elapsed = getElapsedSemesterDays(calendar);
  const elapsedDays = elapsed.length;
  const expectedProgress = semesterTimeProgressPercent(calendar);

  const empty: SemesterDayCompletionReport = {
    overall: 0,
    componentAverage: 0,
    components: { attendance: 0, hifz: 0, muraja: 0, rabt: 0, wajib: 0 },
    expectedProgress,
    completedDays: 0,
    elapsedDays,
    totalDays,
    dayCounts: {
      presentDays: 0,
      absentDays: 0,
      lateDays: 0,
      excusedDays: 0,
      hifzDays: 0,
      rabtPassDays: 0,
      murajaPassDays: 0,
      wajibDays: 0,
    },
  };

  if (totalDays <= 0) return empty;

  let fullComplete = 0;
  let attComplete = 0;
  let hifzComplete = 0;
  let rabtComplete = 0;
  let murComplete = 0;
  let wajibComplete = 0;
  let presentDays = 0;
  let absentDays = 0;
  let lateDays = 0;
  let excusedDays = 0;

  for (const day of elapsed) {
    const d = lookupDayEntry(grades, studentId, day) ?? EMPTY_DAY;
    if (d.attendance === "present") presentDays += 1;
    else if (d.attendance === "late") lateDays += 1;
    else if (d.attendance === "absent") absentDays += 1;
    else if (d.attendance === "excused") excusedDays += 1;
    if (dayAttendanceDone(d)) attComplete += 1;
    if (isHifzChecked(d.hifz)) hifzComplete += 1;
    if (d.rabt === "pass") rabtComplete += 1;
    if (d.muraja === "pass") murComplete += 1;
    if (d.wajib) wajibComplete += 1;
    if (isDayFullyComplete(d, isTalqeen)) fullComplete += 1;
  }

  const achievedComponents = isTalqeen
    ? attComplete + wajibComplete
    : attComplete + hifzComplete + rabtComplete + murComplete;
  const possibleComponents = elapsedDays * (isTalqeen ? 2 : 4);

  return {
    overall: ratioPct(fullComplete, totalDays),
    componentAverage: ratioPct(achievedComponents, possibleComponents),
    components: {
      attendance: ratioPct(attComplete, elapsedDays || totalDays),
      hifz: ratioPct(hifzComplete, elapsedDays || totalDays),
      muraja: ratioPct(murComplete, elapsedDays || totalDays),
      rabt: ratioPct(rabtComplete, elapsedDays || totalDays),
      wajib: ratioPct(wajibComplete, elapsedDays || totalDays),
    },
    expectedProgress,
    completedDays: fullComplete,
    elapsedDays,
    totalDays,
    dayCounts: {
      presentDays,
      absentDays,
      lateDays,
      excusedDays,
      hifzDays: hifzComplete,
      rabtPassDays: rabtComplete,
      murajaPassDays: murComplete,
      wajibDays: wajibComplete,
    },
  };
}

function lookupDayEntry(
  grades: GradesStore,
  studentId: string,
  day: SemesterDayRef,
): DayEntry | undefined {
  return grades[studentId]?.[day.weekNumber]?.days?.[day.dayKey];
}

/** Semester cumulative overall % — can exceed 100. */
export function semesterOverallPercentage(
  studentId: string,
  levelType: Student["levelType"],
  isTalqeen: boolean,
  grades: GradesStore,
  calendar: AcademicCalendar,
  weights: DailyGradeWeights = DEFAULT_DAILY_GRADE_WEIGHTS,
): number {
  const semester = calendar.semester;
  if (!semester?.start_date) {
    return fallbackWeeklyAverage(studentId, isTalqeen, grades, levelType);
  }

  let earned = 0;
  let max = 0;
  for (const week of generateAcademicWeeks(semesterInput(semester))) {
    const elapsedKeys = week.workingDayDates.filter((date) => date <= calendar.operationalDate).map(isoDateToDayKey);
    const part = periodWeekScore(grades[studentId]?.[week.weekNumber], week.workingDayDates.length, elapsedKeys, levelType, isTalqeen, weights);
    earned += part.earned;
    max += part.max;
  }
  return ratioPct(earned, max);
}

export function halaqaSemesterAverage(
  students: Student[],
  isTalqeen: boolean,
  grades: GradesStore,
  calendar: AcademicCalendar,
  weights?: DailyGradeWeights,
): number {
  if (students.length === 0) return 0;
  const sum = students.reduce(
    (acc, s) => acc + semesterOverallPercentage(s.id, s.levelType, isTalqeen, grades, calendar, weights),
    0,
  );
  return Math.round((sum / students.length) * 10) / 10;
}

export interface ComponentPercentages {
  attendance: number;
  hifz: number;
  muraja: number;
  rabt: number;
  wajib: number;
}

export interface StudentReportPercentages {
  overall: number;
  weekOverall: number;
  components: ComponentPercentages;
}

/** Weekly-only report for student/parent portal. */
export interface StudentWeekReport {
  weekNumber: number;
  weekOverall: number;
  components: ComponentPercentages;
}

function ratioPct(earned: number, max: number): number {
  if (max <= 0) return 0;
  return Math.round((earned * 1000) / max) / 10;
}

function accumulateComponentTotals(
  entry: DayEntry | undefined,
  levelType: Student["levelType"],
  isTalqeen: boolean,
  weights: DailyGradeWeights,
  acc: { attE: number; attM: number; hifzE: number; hifzM: number; murE: number; murM: number; rabE: number; rabM: number; wajE: number; wajM: number },
): void {
  const d = entry ?? EMPTY_DAY;
  acc.attE += attendancePoints(d.attendance, weights);
  acc.attM += attendanceMax(weights);
  if (isTalqeen) {
    acc.wajE += d.wajib ? weights.talqeen_wajib : 0;
    acc.wajM += weights.talqeen_wajib;
    return;
  }
  const hifzMax = hifzFullMax(levelType, weights);
  acc.hifzE += isHifzChecked(d.hifz) ? hifzMax : 0;
  acc.hifzM += hifzMax;
  acc.murE += d.muraja === "pass" ? weights.muraja_pass : d.muraja === "fail" ? weights.muraja_fail : 0;
  acc.murM += weights.muraja_pass;
  acc.rabE += d.rabt === "pass" ? weights.rabt_pass : d.rabt === "fail" ? weights.rabt_fail : 0;
  acc.rabM += weights.rabt_pass;
}

/** Component % from semester start through today (elapsed working days). */
export function semesterComponentPercentages(
  studentId: string,
  levelType: Student["levelType"],
  isTalqeen: boolean,
  grades: GradesStore,
  calendar: AcademicCalendar,
  weights: DailyGradeWeights = DEFAULT_DAILY_GRADE_WEIGHTS,
): ComponentPercentages {
  const days = getElapsedSemesterDays(calendar);
  const acc = { attE: 0, attM: 0, hifzE: 0, hifzM: 0, murE: 0, murM: 0, rabE: 0, rabM: 0, wajE: 0, wajM: 0 };
  for (const day of days) {
    accumulateComponentTotals(lookupDayEntry(grades, studentId, day), levelType, isTalqeen, weights, acc);
  }
  return {
    attendance: ratioPct(acc.attE, acc.attM),
    hifz: ratioPct(acc.hifzE, acc.hifzM),
    muraja: ratioPct(acc.murE, acc.murM),
    rabt: ratioPct(acc.rabE, acc.rabM),
    wajib: ratioPct(acc.wajE, acc.wajM),
  };
}

export function studentWeekOverallPercentage(
  studentId: string,
  isTalqeen: boolean,
  grades: GradesStore,
  weekNum: number,
  levelType: Student["levelType"] = "silver",
  calendar?: Pick<AcademicCalendar, "semester" | "operationalDate"> | null,
  weights: DailyGradeWeights = DEFAULT_DAILY_GRADE_WEIGHTS,
): number {
  const week = grades[studentId]?.[weekNum];
  if (!calendar?.semester?.start_date) return weekPercentage(week, isTalqeen, levelType);
  const { earned, max } = studentCalendarWeekScore(week, weekNum, levelType, isTalqeen, calendar, weights);
  return max > 0 ? Math.round((earned * 100) / max) : 0;
}

export function studentCalendarWeekScore(
  week: WeekRecord | undefined,
  weekNum: number,
  levelType: Student["levelType"],
  isTalqeen: boolean,
  calendar: Pick<AcademicCalendar, "semester" | "operationalDate">,
  weights: DailyGradeWeights = DEFAULT_DAILY_GRADE_WEIGHTS,
): WeekScore {
  const { working, elapsed } = calendarWeekDays(calendar, weekNum);
  return periodWeekScore(week, working.length, elapsed.map((day) => day.dayKey), levelType, isTalqeen, weights);
}

/** Component % for a single academic week (current week on portal). */
export function studentWeekComponentPercentages(
  studentId: string,
  levelType: Student["levelType"],
  isTalqeen: boolean,
  grades: GradesStore,
  calendar: AcademicCalendar,
  weekNum: number,
  weights: DailyGradeWeights = DEFAULT_DAILY_GRADE_WEIGHTS,
): ComponentPercentages {
  const { elapsed } = calendarWeekDays(calendar, weekNum);
  const week = grades[studentId]?.[weekNum];
  const acc = { attE: 0, attM: 0, hifzE: 0, hifzM: 0, murE: 0, murM: 0, rabE: 0, rabM: 0, wajE: 0, wajM: 0 };

  if (calendar.semester?.start_date) {
    for (const day of elapsed) {
      accumulateComponentTotals(week?.days?.[day.dayKey], levelType, isTalqeen, weights, acc);
    }
  } else {
    if (week) {
      for (const d of DAYS) {
        accumulateComponentTotals(week.days?.[d.key], levelType, isTalqeen, weights, acc);
      }
    }
  }

  return {
    attendance: ratioPct(acc.attE, acc.attM),
    hifz: ratioPct(acc.hifzE, acc.hifzM),
    muraja: ratioPct(acc.murE, acc.murM),
    rabt: ratioPct(acc.rabE, acc.rabM),
    wajib: ratioPct(acc.wajE, acc.wajM),
  };
}

export function studentWeekReportPercentages(
  studentId: string,
  levelType: Student["levelType"],
  isTalqeen: boolean,
  grades: GradesStore,
  calendar: AcademicCalendar,
  weekNum: number = calendar.currentWeekNumber,
  weights?: DailyGradeWeights,
): StudentWeekReport {
  return {
    weekNumber: weekNum,
    weekOverall: studentWeekOverallPercentage(studentId, isTalqeen, grades, weekNum, levelType, calendar, weights),
    components: studentWeekComponentPercentages(studentId, levelType, isTalqeen, grades, calendar, weekNum, weights),
  };
}

export function studentReportPercentages(
  studentId: string,
  levelType: Student["levelType"],
  isTalqeen: boolean,
  grades: GradesStore,
  calendar: AcademicCalendar,
  weights?: DailyGradeWeights,
): StudentReportPercentages {
  return {
    overall: semesterOverallPercentage(studentId, levelType, isTalqeen, grades, calendar, weights),
    weekOverall: studentWeekOverallPercentage(studentId, isTalqeen, grades, calendar.currentWeekNumber, levelType, calendar, weights),
    components: semesterComponentPercentages(studentId, levelType, isTalqeen, grades, calendar, weights),
  };
}

export function halaqaWeekAverage(
  students: Student[],
  isTalqeen: boolean,
  grades: GradesStore,
  weekNum: number,
  calendar?: AcademicCalendar,
): number {
  if (students.length === 0) return 0;
  const sum = students.reduce(
    (acc, s) => acc + studentWeekOverallPercentage(s.id, isTalqeen, grades, weekNum, s.levelType, calendar),
    0,
  );
  return Math.round((sum / students.length) * 10) / 10;
}

/** Rows for Excel / report «معلومات» sheet. */
export function studentReportPercentRows(
  report: StudentReportPercentages,
  isTalqeen: boolean,
): (string | number)[][] {
  const rows: (string | number)[][] = [
    ["النسب — من بداية الفصل حتى اليوم"],
    ["النسبة الكلية %", report.overall],
    ["نسبة الأسبوع الحالي %", report.weekOverall],
    ["نسبة الحضور %", report.components.attendance],
  ];
  if (isTalqeen) {
    rows.push(["نسبة الواجب %", report.components.wajib]);
  } else {
    rows.push(
      ["نسبة الحفظ %", report.components.hifz],
      ["نسبة المراجعة %", report.components.muraja],
      ["نسبة الربط %", report.components.rabt],
    );
  }
  return rows;
}

/** Legacy fallback when no semester calendar is configured. */
export function fallbackWeeklyAverage(
  studentId: string,
  isTalqeen: boolean,
  grades: GradesStore,
  levelType: Student["levelType"] = "silver",
): number {
  const weeks = grades[studentId];
  if (!weeks) return 0;
  const arr = Object.values(weeks).map((w) => weekPercentage(w, isTalqeen, levelType));
  if (arr.length === 0) return 0;
  return Math.round(arr.reduce((a, b) => a + b, 0) / arr.length);
}

export function formatOverallPercent(pct: number): string {
  if (Number.isInteger(pct) || pct === Math.round(pct * 10) / 10) {
    return `${pct % 1 === 0 ? Math.round(pct) : pct.toFixed(1)}%`;
  }
  return `${pct.toFixed(1)}%`;
}

export function overallPercentColorClass(pct: number): string {
  if (pct >= 80) return "text-success";
  if (pct >= 50) return "text-warning";
  return "text-muted-foreground";
}

/** Re-export for tests — week percentage unchanged for weekly column. */
export type { WeekRecord };
