import type { ReactNode } from "react";
import type { AcademicCalendar } from "@/lib/academic-context";
import type { ComplexFaceTotals, DailyComplexAttendance } from "@/lib/student-portal-data";
import { formatFaceCount } from "@/lib/plan-daily-faces";
import { formatOverallPercent } from "@/lib/semester-grading";
import type { PortalHalaqaWeek } from "@/lib/student-portal-week";
import { weekLabel } from "@/lib/arabic-numbers";
import { BookOpen, Layers, Users } from "lucide-react";

export function StudentPortalHalaqaSection({
  halaqaStats,
  calendar,
  weekNum,
  dailyAttendance,
  complexFaces,
  showWeekly,
  showDailyAttendance,
  showComplexFaces,
}: {
  halaqaStats: PortalHalaqaWeek[];
  calendar: AcademicCalendar;
  weekNum: number;
  dailyAttendance: DailyComplexAttendance | null;
  complexFaces: ComplexFaceTotals | null;
  showWeekly: boolean;
  showDailyAttendance: boolean;
  showComplexFaces: boolean;
}) {
  const showComplexStats = (showDailyAttendance && dailyAttendance) || (showComplexFaces && complexFaces);

  if (!showWeekly && !showComplexStats) return null;

  return (
    <section className="glass-card rounded-2xl p-6 mb-6">
      {showWeekly && (
        <div className="text-center">
          <h2 className="text-xl font-bold text-primary mb-1 flex items-center justify-center gap-2">
            <BookOpen className="w-5 h-5" /> متوسط الحلقات — {weekLabel(weekNum)}
          </h2>
          <p className="text-xs text-muted-foreground mb-6">
            {calendar.semester
              ? `الدرجات المرصودة هذا الأسبوع · ${calendar.semester.name}`
              : "لا يوجد فصل دراسي نشط"}
          </p>
          <div className="flex flex-wrap justify-center gap-x-6 gap-y-5 mx-auto max-w-3xl">
            {halaqaStats.map(stat => (
              <HalaqaGrade key={stat.halaqa.id} stat={stat} />
            ))}
          </div>
        </div>
      )}

      {showComplexStats && (
        <div className={`${showWeekly ? "mt-8 pt-8 border-t border-border" : ""} text-center`}>
          <h3 className="text-lg font-bold text-primary mb-1 flex items-center justify-center gap-2">
            <Layers className="w-5 h-5" /> إحصائيات المجمع
          </h3>
          <p className="text-xs text-muted-foreground mb-5">
            حضور اليوم · أوجه الفصل من بدايته حتى اليوم
          </p>
          <div className="flex flex-wrap justify-center gap-4 mx-auto max-w-3xl">
            {showDailyAttendance && dailyAttendance && (
              <ComplexStatCard
                label="نسبة الحضور اليوم"
                sublabel={
                  dailyAttendance.applicable
                    ? `${dailyAttendance.present} من ${dailyAttendance.total} طالب`
                    : "يوم غير دراسي أو خارج الفصل"
                }
                icon={Users}
              >
                {dailyAttendance.applicable ? (
                  <span className="text-2xl font-bold text-primary">
                    {formatOverallPercent(dailyAttendance.percent)}
                  </span>
                ) : (
                  <span className="text-lg font-bold text-muted-foreground">—</span>
                )}
              </ComplexStatCard>
            )}
            {showComplexFaces && complexFaces && (
              <>
                <ComplexStatCard label="أوجه الحفظ" sublabel="تراكمي — الفصل">
                  <span className="text-2xl font-bold text-primary">
                    {formatFaceCount(complexFaces.hifz)}
                    <span className="text-sm font-normal text-muted-foreground mr-1">وجه</span>
                  </span>
                </ComplexStatCard>
                <ComplexStatCard label="أوجه الربط والمراجعة" sublabel="تراكمي — الفصل">
                  <span className="text-2xl font-bold text-primary">
                    {formatFaceCount(complexFaces.rabt + complexFaces.muraja)}
                    <span className="text-sm font-normal text-muted-foreground mr-1">وجه</span>
                  </span>
                </ComplexStatCard>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function ComplexStatCard({
  label,
  sublabel,
  icon: Icon,
  children,
}: {
  label: string;
  sublabel?: string;
  icon?: typeof Users;
  children: ReactNode;
}) {
  return (
    <div className="rounded-xl border border-primary/25 bg-primary/5 px-6 py-4 min-w-[140px] text-center">
      {Icon && (
        <div className="flex justify-center mb-1">
          <Icon className="w-4 h-4 text-primary" />
        </div>
      )}
      <div className="text-xs text-muted-foreground mb-1">{label}</div>
      {children}
      {sublabel && <div className="text-[10px] text-muted-foreground mt-1">{sublabel}</div>}
    </div>
  );
}

function HalaqaGrade({ stat }: { stat: PortalHalaqaWeek }) {
  const { halaqa, pct, earned, max, recordedCount, studentCount } = stat;
  const r = 36;
  const c = 2 * Math.PI * r;
  const dash = Math.min(pct ?? 0, 100) * c / 100;
  const gradId = `gold-h-${halaqa.id}`;
  return (
    <div className="flex flex-col items-center w-[7.5rem]">
      <div className="relative w-24 h-24">
        <svg viewBox="0 0 100 100" className="-rotate-90 w-full h-full">
          <circle cx="50" cy="50" r={r} fill="none" stroke="var(--border)" strokeWidth="10" />
          <circle
            cx="50" cy="50" r={r} fill="none"
            stroke={`url(#${gradId})`} strokeWidth="10"
            strokeLinecap="round" strokeDasharray={`${dash} ${c}`}
          />
          <defs>
            <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="var(--primary)" />
              <stop offset="100%" stopColor="color-mix(in oklch, var(--primary) 70%, var(--card))" />
            </linearGradient>
          </defs>
        </svg>
        <div className="absolute inset-0 flex items-center justify-center font-bold text-primary text-sm">
          {pct === null ? "—" : formatOverallPercent(pct)}
        </div>
      </div>
      <div className="text-xs font-medium text-primary mt-2 leading-tight">{halaqa.name}</div>
      {pct === null ? (
        <div className="text-xs text-muted-foreground mt-1">لم يُرصد بعد</div>
      ) : (
        <div className="text-xs text-muted-foreground mt-1">
          <div>المجموع {earned} من {max}</div>
          <div>رُصد لـ{recordedCount} من {studentCount}</div>
        </div>
      )}
    </div>
  );
}
