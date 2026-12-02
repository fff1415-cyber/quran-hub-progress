import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { loadStudents, loadHalaqat } from "@/lib/mock-data";
import { gradeViewerSectionLabel, resolveAssistantCode, shouldShowGradeViewerDivider } from "@/lib/halaqa-assistants";
import { getSessionName } from "@/lib/session-role";
import type { AcademicCalendar } from "@/lib/academic-context";
import { formatWeekOptionLabel, getSelectableWeeks } from "@/lib/academic-context";
import { getToken } from "@/lib/auth-session";
import { refreshScientificFromCloud } from "@/lib/cloud-sync";
import { SCIENTIFIC_REFRESH_NEEDED_EVENT } from "@/lib/grade-sync";
import {
  defaultNewProgram,
  HALAQA_PROGRAMS_CHANGED_EVENT,
  loadHalaqaPrograms,
  loadHalaqaProgramsAll,
  loadProgramGrades,
  programLevelLabels,
  programSlots,
  PROGRAM_DAYS,
  saveHalaqaPrograms,
  SCHEDULE_MODE_LABELS,
  type HalaqaProgram,
  type ProgramWeekTotals,
  type ProgramLevel,
  type ProgramScheduleMode,
} from "@/lib/halaqa-programs";
import { buildCombinedProgramTotals, elapsedProgramDays } from "@/lib/halaqa-program-combined-totals";
import { downloadHalaqaProgramsWorkbook } from "@/lib/halaqa-programs-export";
import {
  filterStandardPrograms,
  findScientificProgram,
  isScientificHalaqaProgram,
  SCIENTIFIC_PROGRAM_NAME,
} from "@/lib/scientific-grades-program";
import {
  enabledScientificFields,
  isScientificProgramEnabled,
  loadScientificConfig,
  loadScientificData,
  SCIENTIFIC_FIELD_LABELS,
  SCIENTIFIC_GRADES_CHANGED_EVENT,
  validateDefaultScoresForFields,
  type ScientificGradeField,
} from "@/lib/scientific-grades";
import { CustomFieldSelect } from "@/components/plans/TeacherGradeInputs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { HalaqaProgramAchievementChart } from "@/components/teacher/HalaqaProgramAchievementChart";
import { BarChart3, BookOpen, Download, Info, Plus, Settings2, Trash2 } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useGradeViewerStudents } from "@/hooks/use-grade-viewer-students";
import { useProgramGradeCells } from "@/hooks/use-program-grade-cells";

type Props = {
  halaqaId: number;
  halaqaName: string;
  calendar: AcademicCalendar;
  weekNum: number;
  onWeekChange: (n: number) => void;
  viewerRole: "teacher" | "assistant" | "manager";
  canManagePrograms: boolean;
  readOnly?: boolean;
};

export function TeacherHalaqaProgramsPanel({
  halaqaId,
  halaqaName,
  calendar,
  weekNum,
  onWeekChange,
  viewerRole,
  canManagePrograms,
  readOnly = false,
}: Props) {
  const [mode, setMode] = useState<"fill" | "charts" | "setup">("fill");
  const [programs, setPrograms] = useState<HalaqaProgram[]>(() => loadHalaqaPrograms(halaqaId));
  const programGrades = useProgramGradeCells(halaqaId, calendar.semester?.id ?? null);
  const { grades } = programGrades;
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<HalaqaProgram | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [fromDate, setFromDate] = useState(calendar.semester?.start_date ?? calendar.operationalDate);
  const [toDate, setToDate] = useState(calendar.operationalDate);
  const [historyStatus, setHistoryStatus] = useState<"loading" | "ready" | "failed">("ready");

  const allStudents = useMemo(
    () => loadStudents().filter((s) => s.halaqaId === halaqaId),
    [halaqaId],
  );
  const students = useGradeViewerStudents(
    halaqaId,
    viewerRole,
  );

  const selectableWeeks = useMemo(() => getSelectableWeeks(calendar), [calendar]);
  const daysByWeek = useMemo(
    () => elapsedProgramDays(calendar, selectableWeeks.map(week => week.week_number)),
    [calendar, selectableWeeks],
  );
  const hasPrograms = programs.length > 0 || isScientificProgramEnabled(loadScientificConfig(halaqaId));
  const scientificConfig = loadScientificConfig(halaqaId);
  const scientificSetupError = isScientificProgramEnabled(scientificConfig)
    ? validateDefaultScoresForFields(scientificConfig.fields, scientificConfig.defaultScores) : null;

  useEffect(() => {
    const token = getToken();
    if (!token) return;
    let active = true;
    let running = false;
    let refreshAgain = false;
    const refresh = async () => {
      if (!active || document.hidden) return;
      if (running) {
        refreshAgain = true;
        return;
      }
      running = true;
      try {
        await refreshScientificFromCloud(token);
        if (active) setHistoryStatus("ready");
      } catch { if (active) setHistoryStatus("failed"); }
      finally {
        running = false;
        if (active && refreshAgain) {
          refreshAgain = false;
          void refresh();
        }
      }
    };
    setHistoryStatus("loading");
    void refresh();
    const timer = setInterval(() => void refresh(), 60_000);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    window.addEventListener(SCIENTIFIC_REFRESH_NEEDED_EVENT, refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      window.removeEventListener(SCIENTIFIC_REFRESH_NEEDED_EVENT, refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [halaqaId]);

  const refreshPrograms = () => {
    setPrograms(loadHalaqaPrograms(halaqaId));
  };

  useEffect(() => {
    refreshPrograms();
    const onProgramsChanged = () => refreshPrograms();
    const onSciChanged = () => refreshPrograms();
    window.addEventListener(HALAQA_PROGRAMS_CHANGED_EVENT, onProgramsChanged);
    window.addEventListener(SCIENTIFIC_GRADES_CHANGED_EVENT, onSciChanged);
    const onStorage = (e: StorageEvent) => {
      if (e.key === "qshatawi_halaqa_programs_v1") refreshPrograms();
      if (e.key === "qshatawi_scientific_grades_v1") window.dispatchEvent(new Event(SCIENTIFIC_GRADES_CHANGED_EVENT));
    };
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(HALAQA_PROGRAMS_CHANGED_EVENT, onProgramsChanged);
      window.removeEventListener(SCIENTIFIC_GRADES_CHANGED_EVENT, onSciChanged);
      window.removeEventListener("storage", onStorage);
    };
  }, [halaqaId]);

  const setCell = (studentId: string, programId: string, slotKey: string, value: string) => {
    if (readOnly) return;
    programGrades.setCell(studentId, weekNum, programId, slotKey, value);
  };

  const openNewProgram = () => {
    setEditing(defaultNewProgram(programs.length));
    setEditorOpen(true);
  };

  const openEditProgram = (p: HalaqaProgram) => {
    if (isScientificHalaqaProgram(p)) {
      toast.info("برنامج درجات العلمي يُحدَّث من تبويب التحضير — تعديل البنود والنقاط");
      return;
    }
    setEditing({
      ...p,
      levels: p.levels.map((l) => ({ ...l })),
      weekdays: [...p.weekdays],
    });
    setEditorOpen(true);
  };

  const saveProgram = () => {
    if (!editing) return;
    const name = editing.name.trim();
    const levels = editing.levels
      .map((l) => ({ label: l.label.trim(), score: Math.max(0, Number(l.score) || 0) }))
      .filter((l) => l.label);
    if (!name) {
      toast.error("اسم البرنامج مطلوب");
      return;
    }
    if (levels.length === 0) {
      toast.error("أضف مستوى واحداً على الأقل مع درجته");
      return;
    }
    if (editing.scheduleMode === "weekdays" && editing.weekdays.length === 0) {
      toast.error("اختر يوماً واحداً على الأقل");
      return;
    }
    const payload = { ...editing, name, levels };
    const all = loadHalaqaProgramsAll(halaqaId);
    const exists = all.some((p) => p.id === editing.id);
    const next = exists
      ? all.map((p) => (p.id === editing.id ? payload : p))
      : [...all, payload];
    saveHalaqaPrograms(halaqaId, next);
    refreshPrograms();
    setEditorOpen(false);
    setEditing(null);
    toast.success("تم حفظ البرنامج");
  };

  const removeProgram = (id: string) => {
    if (isScientificHalaqaProgram({ id } as HalaqaProgram)) {
      toast.error("برنامج درجات العلمي يُدار من تبويب التحضير والدرجات");
      return;
    }
    const all = loadHalaqaProgramsAll(halaqaId).map((p) =>
      p.id === id ? { ...p, active: false } : p,
    );
    saveHalaqaPrograms(halaqaId, all);
    refreshPrograms();
    toast.success("تم حذف البرنامج");
  };

  const doExport = () => {
    if (students.length === 0) {
      toast.error("لا يوجد طلاب");
      return;
    }
    if (!hasPrograms) {
      toast.error("لا توجد برامج");
      return;
    }
    downloadHalaqaProgramsWorkbook(students, halaqaId, halaqaName, calendar, fromDate, toDate, grades);
    setExportOpen(false);
    toast.success("تم تصدير برامج الحلقة");
  };

  if (!hasPrograms && !canManagePrograms && historyStatus === "ready") {
    return (
      <div className="glass-card rounded-2xl p-10 text-center text-muted-foreground">
        <BookOpen className="w-10 h-10 mx-auto mb-3 opacity-50" />
        <p>لم يُنشئ المعلم أي برنامج للحلقة بعد.</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="glass-card rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-primary flex items-center gap-2">
            <BookOpen className="w-5 h-5" />
            برنامج الحلقة
          </h2>
          <p className="text-xs text-muted-foreground mt-1">
            مستقل عن الدرجات الرسمية — المجموع والنسبة تجمع كل البرامج معاً
            {readOnly && " — عرض فقط"}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setMode("fill")}
            className={cn(
              "px-3 py-2 rounded-lg text-sm font-bold border",
              mode === "fill"
                ? "border-primary bg-primary/10 text-primary"
                : "border-border hover:bg-secondary",
            )}
          >
            <BookOpen className="w-4 h-4 inline ml-1" />
            التعبئة
          </button>
          <button
            type="button"
            onClick={() => setMode("charts")}
            className={cn(
              "px-3 py-2 rounded-lg text-sm font-bold border",
              mode === "charts"
                ? "border-primary bg-primary/10 text-primary"
                : "border-border hover:bg-secondary",
            )}
          >
            <BarChart3 className="w-4 h-4 inline ml-1" />
            متابعة الإنجاز
          </button>
          {!readOnly && canManagePrograms && (
            <button
              type="button"
              onClick={() => setMode("setup")}
              className={cn(
                "px-3 py-2 rounded-lg text-sm font-bold border",
                mode === "setup"
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-border hover:bg-secondary",
              )}
            >
              <Settings2 className="w-4 h-4 inline ml-1" />
              إعداد البرامج
            </button>
          )}
          <button
            type="button"
            onClick={() => setExportOpen(true)}
            className="px-3 py-2 rounded-lg border border-primary/30 text-primary text-sm font-bold flex items-center gap-1 hover:bg-primary/5"
          >
            <Download className="w-4 h-4" />
            تصدير البرامج
          </button>
        </div>
      </div>

      {historyStatus === "loading" && <p role="status">جارٍ تحميل درجات البرنامج العلمي…</p>}
      {historyStatus === "failed" && <p role="alert">تعذّر تأكيد آخر درجات العلمي. ستُعاد القراءة عند عودة الاتصال؛ لا تُعد التسجيل قبل التحقق من حفظه.</p>}
      {scientificSetupError && <p role="status">إعداد نقاط العلمي غير مكتمل: {scientificSetupError}. يبقى تسجيل التحضير محفوظًا؛ يلزم اعتماد النقاط من إعدادات البرنامج العلمي.</p>}
      {programs.some(p => !isScientificHalaqaProgram(p) && ["الحفظ", "الربط", "المراجعة", "الحضور"].includes(p.name.trim())) &&
        <p className="text-sm text-muted-foreground">درجات العلمي مصدرها تبويب التحضير. البرامج العادية، ولو حملت الاسم نفسه، لها تسجيل مستقل هنا.</p>}
      {programGrades.busy && <p role="status">جارٍ تأكيد درجات البرامج…</p>}
      {programGrades.error && <p role="alert">{programGrades.error}</p>}
      {programGrades.volatile.length > 0 && <a download="program-grade-drafts.json"
        href={`data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(programGrades.volatile))}`}>
        تنزيل المسودات
      </a>}
      {programGrades.error && <Button onClick={programGrades.refresh}>تحديث درجات البرامج</Button>}
      {programGrades.draftCount > 0 && <div role="status">
        <p>بقيت {programGrades.draftCount} مسودة على هذا الجهاز. تُعرض الدرجات المؤكدة في الجدول.</p>
        <Button disabled={programGrades.busy} onClick={programGrades.retry}>إعادة محاولة الحفظ</Button>
      </div>}
      {mode === "setup" && canManagePrograms && !readOnly ? (
        <ProgramSetupSection
          programs={loadHalaqaProgramsAll(halaqaId).filter((p) => p.active !== false && !isScientificHalaqaProgram(p))}
          onAdd={openNewProgram}
          onEdit={openEditProgram}
          onRemove={removeProgram}
        />
      ) : mode === "charts" ? (
        <HalaqaProgramAchievementChart
          halaqaId={halaqaId}
          halaqaName={halaqaName}
          programs={programs}
          grades={grades}
          students={students}
          weekNum={weekNum}
          calendar={calendar}
          selectableWeeks={selectableWeeks}
          daysByWeek={daysByWeek}
          onWeekChange={onWeekChange}
        />
      ) : (
        <ProgramFillSection
          halaqaId={halaqaId}
          programs={programs}
          students={students}
          viewerRole={viewerRole}
          allStudentIds={allStudents.map((s) => s.id)}
          weekNum={weekNum}
          calendar={calendar}
          selectableWeeks={selectableWeeks}
          grades={grades}
          readOnly={readOnly || !programGrades.ready || programGrades.busy}
          onWeekChange={onWeekChange}
          onCellChange={setCell}
          daysByWeek={daysByWeek}
        />
      )}

      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto" dir="rtl">
          <DialogHeader>
            <DialogTitle>
              {editing && loadHalaqaProgramsAll(halaqaId).some((p) => p.id === editing.id)
                ? "تعديل برنامج"
                : "برنامج جديد"}
            </DialogTitle>
          </DialogHeader>
          {editing && (
            <div className="space-y-4 py-2">
              <div>
                <Label>اسم البرنامج</Label>
                <Input
                  value={editing.name}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  placeholder="مثال: حضور الدرس، برنامج المراجعة"
                />
              </div>
              <div>
                <Label>طريقة التطبيق</Label>
                <select
                  value={editing.scheduleMode}
                  onChange={(e) =>
                    setEditing({ ...editing, scheduleMode: e.target.value as ProgramScheduleMode })
                  }
                  className="w-full mt-1 px-3 py-2 rounded-lg bg-input border border-border text-sm"
                >
                  {(Object.keys(SCHEDULE_MODE_LABELS) as ProgramScheduleMode[]).map((k) => (
                    <option key={k} value={k}>
                      {SCHEDULE_MODE_LABELS[k]}
                    </option>
                  ))}
                </select>
              </div>
              {editing.scheduleMode === "weekdays" ? (
                <div>
                  <Label>أيام الأسبوع (يشمل الجمعة والسبت)</Label>
                  <div className="flex flex-wrap gap-2 mt-2">
                    {PROGRAM_DAYS.map((d) => (
                      <label key={d.key} className="flex items-center gap-1 text-sm">
                        <input
                          type="checkbox"
                          checked={editing.weekdays.includes(d.key)}
                          onChange={(e) => {
                            const set = new Set(editing.weekdays);
                            if (e.target.checked) set.add(d.key);
                            else set.delete(d.key);
                            setEditing({ ...editing, weekdays: [...set] });
                          }}
                        />
                        {d.label}
                      </label>
                    ))}
                  </div>
                </div>
              ) : (
                <div>
                  <Label>عدد المرات في الأسبوع</Label>
                  <Input
                    type="number"
                    min={1}
                    max={7}
                    value={editing.timesPerWeek}
                    onChange={(e) =>
                      setEditing({ ...editing, timesPerWeek: Number(e.target.value) || 1 })
                    }
                  />
                </div>
              )}
              <ProgramLevelsEditor
                levels={editing.levels}
                onChange={(levels) => setEditing({ ...editing, levels })}
              />
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setEditorOpen(false)}>
              إلغاء
            </Button>
            <Button onClick={saveProgram}>حفظ البرنامج</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={exportOpen} onOpenChange={setExportOpen}>
        <DialogContent dir="rtl">
          <DialogHeader>
            <DialogTitle>تصدير برامج الحلقة</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3 py-2">
            <div>
              <Label>من تاريخ</Label>
              <Input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
            </div>
            <div>
              <Label>إلى تاريخ</Label>
              <Input
                type="date"
                value={toDate}
                max={calendar.operationalDate}
                onChange={(e) => setToDate(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button onClick={doExport}>تصدير Excel</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ProgramLevelsEditor({
  levels,
  onChange,
}: {
  levels: ProgramLevel[];
  onChange: (levels: ProgramLevel[]) => void;
}) {
  const updateLevel = (index: number, patch: Partial<ProgramLevel>) => {
    onChange(levels.map((l, i) => (i === index ? { ...l, ...patch } : l)));
  };

  const addLevel = () => {
    onChange([...levels, { label: "", score: 0 }]);
  };

  const removeLevel = (index: number) => {
    onChange(levels.filter((_, i) => i !== index));
  };

  return (
    <div>
      <Label>مستويات البرنامج ودرجات كل مستوى</Label>
      <p className="text-xs text-muted-foreground mt-1 mb-2">
        حدّد اسم كل مستوى (ممتاز، جيد، ضعيف…) ودرجته — أنت تتحكم بالكامل
      </p>
      <div className="space-y-2">
        {levels.map((level, i) => (
          <div key={i} className="flex gap-2 items-center">
            <Input
              value={level.label}
              onChange={(e) => updateLevel(i, { label: e.target.value })}
              placeholder="اسم المستوى"
              className="flex-1"
            />
            <Input
              type="number"
              min={0}
              value={level.score}
              onChange={(e) => updateLevel(i, { score: Number(e.target.value) || 0 })}
              placeholder="الدرجة"
              className="w-24"
              dir="ltr"
            />
            <button
              type="button"
              onClick={() => removeLevel(i)}
              className="text-destructive p-2 rounded hover:bg-destructive/10 shrink-0"
              aria-label="حذف المستوى"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={addLevel}
        className="mt-2 text-sm text-primary font-bold flex items-center gap-1 hover:underline"
      >
        <Plus className="w-4 h-4" />
        إضافة مستوى
      </button>
    </div>
  );
}

function ProgramSetupSection({
  programs,
  onAdd,
  onEdit,
  onRemove,
}: {
  programs: HalaqaProgram[];
  onAdd: () => void;
  onEdit: (p: HalaqaProgram) => void;
  onRemove: (id: string) => void;
}) {
  return (
    <section className="glass-card rounded-2xl p-6 space-y-4">
      <button
        type="button"
        onClick={onAdd}
        className="w-full py-3 rounded-xl border-2 border-dashed border-primary/40 text-primary font-bold flex items-center justify-center gap-2 hover:bg-primary/5"
      >
        <Plus className="w-5 h-5" />
        إضافة برنامج جديد
      </button>
      {programs.length === 0 ? (
        <p className="text-center text-sm text-muted-foreground py-6">لا توجد برامج — ابدأ بإضافة برنامج</p>
      ) : (
        programs.map((p) => {
          if (isScientificHalaqaProgram(p)) return null;
          const slots = programSlots(p);
          return (
            <div key={p.id} className="rounded-xl border border-border p-4 bg-secondary/20">
              <div className="flex justify-between items-start gap-2 mb-2">
                <div>
                  <div className="font-bold">{p.name}</div>
                  <div className="text-xs text-muted-foreground">
                    {SCHEDULE_MODE_LABELS[p.scheduleMode]} · {slots.map((s) => s.label).join("، ") || "—"}
                  </div>
                  <div className="text-xs text-muted-foreground mt-1">
                    المستويات: {p.levels.map((l) => `${l.label} (${l.score})`).join(" · ")}
                  </div>
                </div>
                <div className="flex gap-1">
                  <button
                    type="button"
                    onClick={() => onEdit(p)}
                    className="text-xs px-2 py-1 rounded border border-border hover:bg-secondary"
                  >
                    تعديل
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemove(p.id)}
                    className="text-destructive p-1.5 rounded hover:bg-destructive/10"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          );
        })
      )}
    </section>
  );
}

function ProgramFillSection({
  halaqaId,
  programs,
  students,
  viewerRole,
  allStudentIds,
  weekNum,
  calendar,
  selectableWeeks,
  grades,
  readOnly,
  onWeekChange,
  onCellChange,
  daysByWeek,
}: {
  halaqaId: number;
  programs: HalaqaProgram[];
  students: ReturnType<typeof loadStudents>;
  viewerRole: "teacher" | "assistant" | "manager";
  allStudentIds: string[];
  weekNum: number;
  calendar: AcademicCalendar;
  selectableWeeks: ReturnType<typeof getSelectableWeeks>;
  grades: ReturnType<typeof loadProgramGrades>;
  readOnly: boolean;
  onWeekChange: (n: number) => void;
  onCellChange: (studentId: string, programId: string, slotKey: string, value: string) => void;
  daysByWeek: Record<number, string[]>;
}) {
  const standardPrograms = useMemo(() => filterStandardPrograms(programs), [programs]);
  const scientificProgram = useMemo(() => findScientificProgram(programs), [programs]);
  const [sciDataVersion, setSciDataVersion] = useState(0);
  const sciConfig = useMemo(() => loadScientificConfig(halaqaId), [halaqaId, sciDataVersion]);
  const sciFields = useMemo(
    (): ScientificGradeField[] => enabledScientificFields(sciConfig.fields),
    [sciConfig.fields, sciDataVersion],
  );
  const sciData = useMemo(
    () => loadScientificData(halaqaId),
    [halaqaId, sciDataVersion],
  );

  const cumulativeWeekNums = useMemo(
    () => selectableWeeks.filter((w) => w.week_number <= weekNum).map((w) => w.week_number),
    [selectableWeeks, weekNum],
  );

  const allStudentIdsKey = useMemo(() => [...allStudentIds].sort().join(","), [allStudentIds]);

  const refreshScientificData = useCallback(() => {
    setSciDataVersion((v) => v + 1);
  }, []);

  useEffect(() => {
    const onScientificChanged = () => refreshScientificData();
    window.addEventListener(SCIENTIFIC_GRADES_CHANGED_EVENT, onScientificChanged);
    return () => window.removeEventListener(SCIENTIFIC_GRADES_CHANGED_EVENT, onScientificChanged);
  }, [refreshScientificData]);

  const showScientific = isScientificProgramEnabled(sciConfig) && sciFields.length > 0;
  if (programs.length === 0 && !showScientific) {
    return (
      <div className="glass-card rounded-2xl p-8 text-center text-muted-foreground">
        <p>لا توجد برامج — انتقل إلى «إعداد البرامج» لإنشاء برنامج</p>
      </div>
    );
  }

  const halaqa = loadHalaqat().find((h) => h.id === halaqaId);
  const assistantCode = halaqa && viewerRole === "assistant" ? resolveAssistantCode(halaqa, getSessionName()) : undefined;
  const columnCount = 1 + standardPrograms.reduce((sum, p) => sum + programSlots(p).length, 0) +
    (showScientific ? sciFields.length + 2 : 0) + 4;
  const sciWeeklyColSpan = showScientific ? sciFields.length + 1 : 0;
  const sciCumulativeColSpan = showScientific ? 1 : 0;

  return (
    <div className="glass-card rounded-2xl p-4 overflow-x-auto">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select value={String(weekNum)} onValueChange={(v) => onWeekChange(Number(v))}>
          <SelectTrigger className="w-[min(100%,320px)] font-bold">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {selectableWeeks.map((wk) => (
              <SelectItem key={wk.week_number} value={String(wk.week_number)}>
                {formatWeekOptionLabel(wk, wk.week_number === calendar.currentWeekNumber)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          إدخال درجات الأسبوع {weekNum} · مجموع أسبوعي + تراكمي من الأسبوع 1
        </p>
      </div>

      {students.length === 0 ? (
        <p className="text-center py-8 text-muted-foreground text-sm">لا يوجد طلاب</p>
      ) : (
        <table className="w-full text-sm border-collapse min-w-[640px]">
          <thead>
            <tr className="bg-secondary/50">
              <th className="p-2 text-right sticky right-0 bg-secondary z-10 min-w-[120px]">الطالب</th>
              {standardPrograms.map((p) => {
                const slots = programSlots(p);
                return (
                  <th
                    key={p.id}
                    colSpan={slots.length}
                    className="p-2 border-r border-border text-primary text-center"
                  >
                    {p.name}
                  </th>
                );
              })}
              {showScientific && (
                <>
                  <th
                    colSpan={sciWeeklyColSpan}
                    className="p-2 border-r border-border text-center bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 font-bold"
                  >
                    {scientificProgram?.name ?? SCIENTIFIC_PROGRAM_NAME} — أسبوع {weekNum}
                  </th>
                  <th
                    colSpan={sciCumulativeColSpan}
                    className="p-2 border-r border-border text-center bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 font-bold"
                  >
                    {scientificProgram?.name ?? SCIENTIFIC_PROGRAM_NAME} — تراكمي
                  </th>
                </>
              )}
              <th colSpan={2} className="p-2 border-r border-border text-sky-800 dark:text-sky-300 text-center bg-sky-500/10 font-bold">
                إجمالي أسبوعي
              </th>
              <th colSpan={2} className="p-2 border-r border-border text-primary text-center bg-primary/10 font-bold">
                إجمالي تراكمي
              </th>
            </tr>
            <tr className="bg-secondary/30 text-xs text-muted-foreground">
              <th className="sticky right-0 bg-secondary" />
              {standardPrograms.flatMap((p) => {
                const slots = programSlots(p);
                return slots.map((sl) => (
                  <th key={`${p.id}-${sl.key}`} className="p-1 border-r border-border min-w-[72px]">
                    {sl.label}
                  </th>
                ));
              })}
              {showScientific && (
                <>
                  {sciFields.map((field) => (
                    <th
                      key={`sci-w-${field}`}
                      className="p-1 border-r border-border min-w-[64px] text-emerald-800 dark:text-emerald-400 font-bold"
                    >
                      {SCIENTIFIC_FIELD_LABELS[field]}
                    </th>
                  ))}
                  <th className="p-1 border-r border-border min-w-[56px] text-emerald-800 dark:text-emerald-400 font-bold">
                    الكلي
                  </th>
                  <th className="p-1 border-r border-border min-w-[56px] text-emerald-700 dark:text-emerald-400 font-bold">
                    الكلي
                  </th>
                </>
              )}
              <th className="p-1 border-r border-border min-w-[56px] text-sky-800 dark:text-sky-300 font-bold">رقم</th>
              <th className="p-1 border-r border-border min-w-[48px] text-sky-800 dark:text-sky-300 font-bold">%</th>
              <th className="p-1 border-r border-border min-w-[56px] text-primary font-bold">رقم</th>
              <th className="p-1 border-r border-border min-w-[48px] text-primary font-bold">%</th>
            </tr>
          </thead>
          <tbody>
            {students.map((s, index) => {
              const startsSection = shouldShowGradeViewerDivider(s, students[index - 1], viewerRole, halaqa, assistantCode);
              const weekly = buildCombinedProgramTotals(
                standardPrograms,
                grades,
                s.id,
                [weekNum],
                sciData,
                sciFields,
                daysByWeek,
                sciConfig,
              );
              const cumulative = buildCombinedProgramTotals(
                standardPrograms,
                grades,
                s.id,
                cumulativeWeekNums,
                sciData,
                sciFields,
                daysByWeek,
                sciConfig,
              );
              return (
                <Fragment key={s.id}>
                {startsSection && <tr><th colSpan={columnCount} className="p-3 text-right text-xs font-bold bg-primary/10 border-y border-primary/25">
                  {gradeViewerSectionLabel(viewerRole)}
                </th></tr>}
                <tr className="border-b border-border/50 hover:bg-accent/20">
                  <td className="p-2 sticky right-0 bg-card font-medium">{s.name}</td>
                  {standardPrograms.flatMap((p) => {
                    const slots = programSlots(p);
                    const vals = grades[s.id]?.[weekNum]?.[p.id];
                    return slots.map((sl) => (
                      <td key={`${s.id}-${p.id}-${sl.key}`} className="p-1 border-r border-border/30">
                        <CustomFieldSelect
                          value={vals?.[sl.key] ?? ""}
                          options={programLevelLabels(p)}
                          disabled={readOnly}
                          onChange={(v) => onCellChange(s.id, p.id, sl.key, v)}
                        />
                      </td>
                    ));
                  })}
                  {showScientific && weekly.sciTotals && cumulative.sciTotals && (
                    <>
                      {sciFields.map((field) => (
                        <td
                          key={`${s.id}-sci-w-${field}`}
                          className="p-1 border-r border-border/30 text-center text-xs font-bold bg-emerald-500/10"
                        >
                          {weekly.scientificRecordedFields.has(field) ? weekly.sciTotals![field] : "—"}
                        </td>
                      ))}
                      <td className="p-1 border-r border-border/30 text-center text-xs font-bold bg-emerald-500/15">
                        {weekly.scientificRecordedFields.size ? weekly.sciTotals.total : "—"}
                      </td>
                      <td className="p-1 border-r border-border/30 text-center text-xs font-bold bg-emerald-500/10">
                        {cumulative.scientificRecordedFields.size ? cumulative.sciTotals.total : "—"}
                      </td>
                    </>
                  )}
                  <td className="p-1 border-r border-border/30 text-center text-xs font-bold text-sky-800 dark:text-sky-300 bg-sky-500/5">
                    {weekly.unresolvedSlots ? "غير مكتمل" : weekly.hasData ? weekly.earned : "—"}
                  </td>
                  <td className="p-1 border-r border-border/30 text-center bg-sky-500/5">
                    <ProgramsTotalsBreakdown
                      percent={weekly.percent}
                      filled={weekly.hasData}
                      percentAvailable={weekly.hasPercent}
                      programs={weekly.programBreakdown}
                      scientific={
                        showScientific && weekly.sciTotals && weekly.scientificRecordedFields.size
                          ? { name: scientificProgram?.name ?? SCIENTIFIC_PROGRAM_NAME, earned: weekly.sciTotals.total }
                          : null
                      }
                      title="البرامج — تفصيل أسبوعي"
                      hint={`الأسبوع ${weekNum} فقط`}
                    />
                  </td>
                  <td className="p-1 border-r border-border/30 text-center text-xs font-bold text-primary bg-primary/5">
                    {cumulative.unresolvedSlots ? "غير مكتمل" : cumulative.hasData ? cumulative.earned : "—"}
                  </td>
                  <td className="p-1 border-r border-border/30 text-center bg-primary/5">
                    <ProgramsTotalsBreakdown
                      percent={cumulative.percent}
                      filled={cumulative.hasData}
                      percentAvailable={cumulative.hasPercent}
                      programs={cumulative.programBreakdown}
                      scientific={
                        showScientific && cumulative.sciTotals && cumulative.scientificRecordedFields.size
                          ? { name: scientificProgram?.name ?? SCIENTIFIC_PROGRAM_NAME, earned: cumulative.sciTotals.total }
                          : null
                      }
                      title="البرامج — تفصيل تراكمي"
                      hint="من الأسبوع 1 حتى الأسبوع المحدد"
                    />
                  </td>
                </tr>
                </Fragment>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

function ProgramsTotalsBreakdown({
  percent,
  filled,
  percentAvailable = true,
  programs,
  scientific,
  title,
  hint,
}: {
  percent: number;
  filled: boolean;
  percentAvailable?: boolean;
  programs: { program: HalaqaProgram; totals: ProgramWeekTotals }[];
  scientific: { name: string; earned: number } | null;
  title: string;
  hint: string;
}) {
  const displayPercent = filled && percentAvailable ? `${percent}%` : "—";
  const hasBreakdown = programs.length > 0 || scientific !== null;

  if (!hasBreakdown) {
    return <span className="text-xs font-bold text-primary">{displayPercent}</span>;
  }

  return (
    <div className="inline-flex items-center justify-center gap-0.5 min-w-0">
      <span className="text-xs font-bold text-primary">{displayPercent}</span>
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="inline-flex shrink-0 items-center justify-center w-5 h-5 rounded-full text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors"
            aria-label={title}
          >
            <Info className="w-3.5 h-3.5" />
          </button>
        </PopoverTrigger>
        <PopoverContent
          side="left"
          align="center"
          className="w-64 p-0 overflow-hidden"
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          <div className="px-3 py-2 border-b border-border bg-primary/5">
            <p className="text-xs font-bold text-primary">{title}</p>
            <p className="text-[10px] text-muted-foreground mt-0.5">{hint}</p>
          </div>
          <ul className="p-2 space-y-1">
            {programs.map(({ program, totals }) => (
              <li
                key={program.id}
                className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-muted/50"
              >
                <div className="flex-1 min-w-0 text-right">
                  <div className="text-xs font-medium text-foreground leading-tight truncate">{program.name}</div>
                  {totals.filledSlots > 0 && (
                    <div className="text-[9px] text-muted-foreground leading-tight mt-0.5">
                      {totals.unresolvedSlots ? "توجد قيمة سابقة بلا نقاط معتمدة في الإعدادات الحالية" : `${totals.earned} من ${totals.maxPossible}`}
                    </div>
                  )}
                </div>
                <span className="text-sm font-bold shrink-0 text-primary">
                  {totals.unresolvedSlots ? "غير مكتمل" : totals.filledSlots > 0 ? `${totals.percent}%` : "—"}
                </span>
              </li>
            ))}
            {scientific && (
              <li className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-muted/50 bg-emerald-500/5">
                <div className="flex-1 min-w-0 text-right">
                  <div className="text-xs font-medium text-emerald-800 dark:text-emerald-300 leading-tight truncate">
                    {scientific.name}
                  </div>
                  <div className="text-[9px] text-muted-foreground leading-tight mt-0.5">مجموع نقاط</div>
                </div>
                <span className="text-sm font-bold shrink-0 text-emerald-700 dark:text-emerald-400">
                  {scientific.earned}
                </span>
              </li>
            )}
          </ul>
        </PopoverContent>
      </Popover>
    </div>
  );
}
