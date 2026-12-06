import type { AcademicCalendar } from "@/lib/academic-context";
import type { GradesStore, Halaqa, Student } from "@/lib/mock-data";
import { studentCalendarWeekScore } from "@/lib/semester-grading";

export interface PortalHalaqaWeek {
  halaqa: Halaqa;
  studentCount: number;
  recordedCount: number;
  earned: number;
  max: number;
  pct: number | null;
}

export function buildStudentPortalWeek(
  halaqat: Halaqa[],
  students: Student[],
  grades: GradesStore,
  calendar: AcademicCalendar,
) {
  const byHalaqa = new Map(
    halaqat.map((halaqa) => [
      halaqa.id,
      { halaqa, studentCount: 0, recordedCount: 0, earned: 0, max: 0, percentSum: 0 },
    ]),
  );
  const ranked: {
    student: Student;
    halaqa: Halaqa;
    earned: number;
    max: number;
    pct: number;
  }[] = [];
  const week = calendar.currentWeekNumber;

  for (const student of students) {
    const group = byHalaqa.get(student.halaqaId);
    if (!group) continue;
    group.studentCount++;
    const { earned, max, recorded } = studentCalendarWeekScore(
      grades[student.id]?.[week],
      week,
      student.levelType,
      group.halaqa.isTalqeen,
      calendar,
    );
    if (!recorded || max <= 0) continue;

    const pct = (earned * 100) / max;
    group.recordedCount++;
    group.earned += earned;
    group.max += max;
    group.percentSum += pct;
    ranked.push({ student, halaqa: group.halaqa, earned, max, pct });
  }

  const halaqaStats: PortalHalaqaWeek[] = Array.from(
    byHalaqa.values(),
    ({ percentSum, ...group }) => ({
      ...group,
      pct:
        group.recordedCount > 0 ? Math.round((percentSum / group.recordedCount) * 10) / 10 : null,
    }),
  );
  ranked.sort((a, b) => b.pct - a.pct);
  return { halaqaStats, top15: ranked.slice(0, 15) };
}
