import { flushConfirmedGrades, refreshConfirmedGrades } from "./grade-sync";
// Cloud sync layer — all data via Hostinger PHP API
import type { DayEntry, GradesStore, Halaqa, LatePermission, MessageTemplateKey, SardHistoryItem, SardQueueItem, Student } from "./mock-data";
import type { ScientificScoreCell, ScientificScoreLocation } from "./scientific-grades";
import {
  saveHalaqat,
  saveLatePermissions,
  saveMessageTemplates,
  saveSardHistory,
  saveSardQueue,
  loadSardQueue,
  saveStudents,
  loadStudents,
  loadHalaqat,
  ensureGradesSemester,
} from "./mock-data";
import { saveWeeklyTestsSettings, saveWeeklyTests, ensureWeeklyTestsSemester } from "./weekly-tests";
import { saveStaffAttendanceSettings, saveStaffCheckIns } from "./staff-attendance";
import { normalizeExtraAssistants } from "./halaqa-assistants";
import { saveStudentPortalVisibility, type StudentPortalVisibility } from "./student-portal-settings";
import { saveComplexFeatures, type ComplexFeatures } from "./complex-features";
import {
  loadFinancialLedger,
  mergeFinancialLedgerStores,
  parseFinancialLedgerRaw,
  saveFinancialLedger,
  type FinancialLedgerStore,
} from "./financial-ledger";
import { savePushNotificationSettings, type PushNotificationSettings } from "./push-notification-settings";
import { saveTarbawiStore, type TarbawiStore, ensureTarbawiSemester, mergeTarbawiStores, loadTarbawiStore } from "./tarbawi-program";
import type { AcademicPhaseRecord } from "./academic-record";
import { saveAcademicRecords } from "./academic-record";
import type { HalaqaProgramsStore } from "./halaqa-programs";
import { saveAllHalaqaPrograms } from "./halaqa-programs";
import {
  secureListStudents,
  secureListHalaqatFull,
  listPublicStudents,
  listPublicHalaqat,
  secureUpsertStudents,
  securePatchStudent,
  secureDeleteStudent,
  secureUpsertHalaqat,
  secureDeleteHalaqa,
  secureListRoleAccounts,
  secureUpsertRoleAccount,
  secureDeleteRoleAccount,
  secureListAppState,
  secureSetAppState,
  secureSaveScientificStore,
  secureSaveScientificConfig,
} from "./secure-data.functions";
import { fetchActiveCalendar, loadCachedCalendar } from "./academic-context";
import { mergeAbsenceAlertRecordFromCloud, ABSENCE_ALERTS_APP_STATE_KEY } from "./semester-absence";
import { getActiveComplexId } from "@/lib/tenant";
import {
  getAuthItem,
  getToken,
  setToken,
  clearToken,
  hasAuthToken,
} from "@/lib/auth-session";

export { getToken, setToken, clearToken, hasAuthToken };

const SYNC_FRESH_KEY = "qs_cloud_sync_at";
/** Skip full roster + app_state pull when synced recently (navigation within session). */
const SYNC_TTL_MS = 3 * 60 * 1000;

export function isCloudSyncFresh(): boolean {
  if (typeof sessionStorage === "undefined") return false;
  const raw = sessionStorage.getItem(SYNC_FRESH_KEY);
  if (!raw) return false;
  const at = Number(raw);
  return Number.isFinite(at) && Date.now() - at < SYNC_TTL_MS;
}

export function markCloudSyncFresh(): void {
  if (typeof sessionStorage !== "undefined") {
    sessionStorage.setItem(SYNC_FRESH_KEY, String(Date.now()));
  }
}

export function invalidateCloudSyncCache(): void {
  if (typeof sessionStorage !== "undefined") {
    sessionStorage.removeItem(SYNC_FRESH_KEY);
  }
}

interface CloudStudentRow {
  id: string;
  name: string;
  halaqa_id: number;
  national_id?: string;
  parent_phone?: string;
  student_phone?: string;
  level: string;
  level_type: string;
  institute_level?: string | null;
  phase_number?: number | null;
  assigned_to: string | null;
  assigned_assistant_code?: string | null;
  memorized: string | null;
}

interface CloudHalaqaRow {
  id: number;
  name: string;
  is_talqeen: boolean | number;
  teacher_name: string;
  teacher_code?: string;
  assistant_name: string;
  assistant_code?: string;
  extra_assistants?: unknown;
}

function rowToStudent(r: CloudStudentRow): Student {
  const phaseFromRow = r.phase_number ?? parseInt(r.level, 10);
  const phaseNumber = Number.isFinite(phaseFromRow) && phaseFromRow > 0 ? phaseFromRow : undefined;
  return {
    id: r.id,
    name: r.name,
    halaqaId: Number(r.halaqa_id),
    nationalId: r.national_id ?? "",
    parentPhone: r.parent_phone ?? "",
    studentPhone: r.student_phone ?? undefined,
    level: r.level,
    levelType: r.level_type === "silver" ? "silver" : "gold",
    instituteLevel: r.institute_level ?? undefined,
    phaseNumber,
    assignedTo: (r.assigned_to as "teacher" | "assistant" | undefined) ?? undefined,
    assignedAssistantCode: r.assigned_assistant_code ?? undefined,
    memorized: r.memorized ?? undefined,
  };
}
function rowToHalaqa(r: CloudHalaqaRow): Halaqa {
  const extras = normalizeExtraAssistants(r.extra_assistants);
  return {
    id: Number(r.id),
    name: r.name,
    isTalqeen: Boolean(r.is_talqeen),
    teacherName: r.teacher_name ?? "",
    teacherCode: r.teacher_code ?? "",
    assistantName: r.assistant_name ?? "",
    assistantCode: r.assistant_code ?? "",
    extraAssistants: extras.length > 0 ? extras : undefined,
  };
}
function studentToRow(s: Student): CloudStudentRow {
  const phase = s.phaseNumber ?? parseInt(s.level, 10);
  return {
    id: s.id,
    name: s.name,
    halaqa_id: s.halaqaId,
    national_id: s.nationalId,
    parent_phone: s.parentPhone,
    student_phone: s.studentPhone ?? "",
    level: s.level,
    level_type: s.levelType,
    institute_level: s.instituteLevel ?? null,
    phase_number: Number.isFinite(phase) && phase > 0 ? phase : null,
    assigned_to: s.assignedTo ?? null,
    assigned_assistant_code: s.assignedAssistantCode ?? null,
    memorized: s.memorized ?? null,
  };
}
function halaqaToRow(h: Halaqa): CloudHalaqaRow {
  const extras = normalizeExtraAssistants(h.extraAssistants);
  return {
    id: h.id,
    name: h.name,
    is_talqeen: h.isTalqeen,
    teacher_name: h.teacherName,
    teacher_code: h.teacherCode,
    assistant_name: h.assistantName,
    assistant_code: h.assistantCode,
    extra_assistants: extras.length > 0 ? extras : null,
  };
}

function resolveComplexIdHint(explicit?: number): number | undefined {
  if (explicit && explicit > 0) return explicit;
  const active = getActiveComplexId();
  if (active && active > 0) return active;
  const fromSession = Number(getAuthItem("qs_complex") ?? 0);
  return Number.isFinite(fromSession) && fromSession > 0 ? fromSession : undefined;
}

/** Fetch halaqat for a known complex id — does not depend on module-level tenant cache alone. */
export async function fetchHalaqatForComplex(complexId: number): Promise<Halaqa[]> {
  if (!Number.isFinite(complexId) || complexId <= 0) return [];

  const token = getToken();
  let rows: CloudHalaqaRow[] = [];

  if (token) {
    const auth = await Promise.allSettled([secureListHalaqatFull({ data: { token } })]);
    if (auth[0].status === "fulfilled" && Array.isArray(auth[0].value) && auth[0].value.length > 0) {
      rows = auth[0].value as CloudHalaqaRow[];
    }
  }

  if (rows.length === 0) {
    try {
      const pub = await listPublicHalaqat(complexId);
      if (Array.isArray(pub)) rows = pub as CloudHalaqaRow[];
    } catch (e) {
      console.warn("Public halaqat fetch failed:", e);
    }
  }

  const halaqat = rows
    .map(rowToHalaqa)
    .filter((h) => Number.isFinite(h.id) && h.id > 0 && h.name.trim() !== "");

  if (halaqat.length > 0) saveHalaqat(halaqat);
  return halaqat;
}

/** Fetch halaqat from API — authenticated first, then public fallback. Always caches locally. */
export async function fetchHalaqatRoster(complexId?: number): Promise<Halaqa[]> {
  const cid = resolveComplexIdHint(complexId);
  if (cid) return fetchHalaqatForComplex(cid);

  const token = getToken();
  let rows: CloudHalaqaRow[] = [];

  if (token) {
    const auth = await Promise.allSettled([
      secureListHalaqatFull({ data: { token } }),
    ]);
    if (auth[0].status === "fulfilled" && Array.isArray(auth[0].value)) {
      rows = auth[0].value as CloudHalaqaRow[];
    }
  }

  if (rows.length === 0) {
    try {
      const pub = await listPublicHalaqat();
      if (Array.isArray(pub)) rows = pub as CloudHalaqaRow[];
    } catch (e) {
      console.warn("Public halaqat fetch failed:", e);
    }
  }

  const halaqat = rows
    .map(rowToHalaqa)
    .filter((h) => Number.isFinite(h.id) && h.id > 0 && h.name.trim() !== "");

  if (halaqat.length > 0) saveHalaqat(halaqat);
  return halaqat;
}

export async function fetchSardRoster() {
  const token = tokenOrThrow();
  const [students, halaqat] = await Promise.all([
    secureListStudents({ data: { token } }),
    secureListHalaqatFull({ data: { token } }),
  ]);
  if (getToken() !== token) throw new Error("تغيّرت جلسة الدخول");
  return { students: (students as CloudStudentRow[]).map(rowToStudent), halaqat: (halaqat as CloudHalaqaRow[]).map(rowToHalaqa) };
}

export async function syncFromCloud(options?: {
  force?: boolean;
}): Promise<{ students: Student[]; halaqat: Halaqa[] } | null> {
  try {
    if (!options?.force && isCloudSyncFresh()) {
      return { students: loadStudents(), halaqat: loadHalaqat() };
    }

    const token = getToken();
    let halaqat: Halaqa[];
    let students: Student[];

    if (token) {
      const [hResult, sResult] = await Promise.allSettled([
        secureListHalaqatFull({ data: { token } }),
        secureListStudents({ data: { token } }),
      ]);
      if (hResult.status === "fulfilled") {
        halaqat = (hResult.value as CloudHalaqaRow[]).map(rowToHalaqa);
      } else {
        halaqat = await fetchHalaqatRoster();
      }
      if (sResult.status === "fulfilled") {
        students = (sResult.value as CloudStudentRow[]).map(rowToStudent);
      } else {
        try {
          students = ((await listPublicStudents()) as CloudStudentRow[]).map(rowToStudent);
        } catch {
          students = [];
        }
      }
    } else {
      const [hResult, sResult] = await Promise.allSettled([
        listPublicHalaqat(),
        listPublicStudents(),
      ]);
      halaqat =
        hResult.status === "fulfilled"
          ? (hResult.value as CloudHalaqaRow[]).map(rowToHalaqa)
          : [];
      students =
        sResult.status === "fulfilled"
          ? (sResult.value as CloudStudentRow[]).map(rowToStudent)
          : [];
      if (halaqat.length === 0) {
        halaqat = await fetchHalaqatRoster();
      }
    }

    // Persist core roster first — never overwrite existing cache with an empty list.
    if (halaqat.length > 0) saveHalaqat(halaqat);
    saveStudents(students);

    if (token) {
      try {
        const calendar = await fetchActiveCalendar(!loadCachedCalendar());
        ensureGradesSemester(calendar.semester?.id ?? null);
        ensureWeeklyTestsSemester(calendar.semester?.id ?? null);
        ensureTarbawiSemester(calendar.semester?.id ?? null);

        const sardBeforePull = JSON.stringify(loadSardQueue());
        const scientificConfigBeforePull = scientificConfigGeneration;
        const scientificDataBeforePull = scientificDataGeneration;
        const stateRows = await secureListAppState({ data: { token } });
        const state = new Map(stateRows.map((row) => [row.key, row.value]));
        sessionStorage.setItem("qs_syncing", "1");
        await refreshConfirmedGrades();
        if (state.has("weekly_tests")) saveWeeklyTests(state.get("weekly_tests") as import("./weekly-tests").WeeklyTestsStore);
        if (state.has("weekly_tests_settings")) saveWeeklyTestsSettings(state.get("weekly_tests_settings") as import("./weekly-tests").WeeklyTestsSettings);
        if (state.has("staff_attendance_settings")) saveStaffAttendanceSettings(state.get("staff_attendance_settings") as import("./staff-attendance").StaffAttendanceSettings);
        if (state.has("staff_attendance")) {
          const {
            loadStaffCheckIns,
            mergeStaffCheckIns,
            saveStaffCheckIns,
          } = await import("./staff-attendance");
          const cloud = state.get("staff_attendance") as import("./staff-attendance").StaffCheckIn[];
          const merged = mergeStaffCheckIns(cloud, loadStaffCheckIns());
          saveStaffCheckIns(merged, { sync: false });
        }
        if (state.has("sard_queue") && JSON.stringify(loadSardQueue()) === sardBeforePull) saveSardQueue(state.get("sard_queue") as SardQueueItem[]);
        if (state.has("sard_history")) saveSardHistory(state.get("sard_history") as SardHistoryItem[]);
        if (state.has("academic_records")) saveAcademicRecords(state.get("academic_records") as AcademicPhaseRecord[]);
        if (state.has("halaqa_programs")) {
          const cloud = state.get("halaqa_programs") as HalaqaProgramsStore;
          const { loadAllHalaqaPrograms, mergeHalaqaProgramsStores, saveAllHalaqaPrograms } = await import(
            "./halaqa-programs"
          );
          const merged = mergeHalaqaProgramsStores(cloud, loadAllHalaqaPrograms());
          saveAllHalaqaPrograms(merged);
        }
        if (state.has("scientific_grades") && scientificDataBeforePull === scientificDataGeneration) {
          const {
            loadScientificGradesStore,
            mergeScientificGradesStores,
            saveScientificGradesStore,
          } = await import("./scientific-grades");
          const cloud = state.get("scientific_grades") as import("./scientific-grades").ScientificGradesStore;
          const local = loadScientificGradesStore();
          const merged = mergeScientificGradesStores(local, cloud);
          merged.configs = scientificConfigBeforePull === scientificConfigGeneration ? cloud.configs ?? {} : local.configs;
          saveScientificGradesStore(merged);
        }
        if (state.has(ABSENCE_ALERTS_APP_STATE_KEY)) {
          mergeAbsenceAlertRecordFromCloud(state.get(ABSENCE_ALERTS_APP_STATE_KEY));
        }
        if (state.has("message_templates")) saveMessageTemplates(state.get("message_templates") as Record<MessageTemplateKey, string>);
        if (state.has("late_permissions")) saveLatePermissions(state.get("late_permissions") as LatePermission[]);
        if (state.has("student_portal_settings")) saveStudentPortalVisibility(state.get("student_portal_settings") as StudentPortalVisibility);
        if (state.has("push_notification_settings")) {
          savePushNotificationSettings(state.get("push_notification_settings") as PushNotificationSettings);
        }
        if (state.has("complex_features")) saveComplexFeatures(state.get("complex_features") as ComplexFeatures);
        if (state.has("financial_ledger")) {
          const cloud = parseFinancialLedgerRaw(state.get("financial_ledger"));
          const local = loadFinancialLedger();
          const { merged } = mergeFinancialLedgerStores(cloud, local);
          saveFinancialLedger(merged, { sync: false });
        } else {
          const local = loadFinancialLedger();
          if (local.entries.length > 0) {
            try {
              await secureSetAppState({ data: { token, key: "financial_ledger", value: local } });
            } catch {
              /* ignore — will retry on next save */
            }
          }
        }
        if (state.has("tarbawi_program")) {
          const cloud = state.get("tarbawi_program") as TarbawiStore;
          const local = loadTarbawiStore();
          const { merged } = mergeTarbawiStores(local, cloud);
          saveTarbawiStore(merged);
        }
        sessionStorage.removeItem("qs_syncing");
      } catch (stateErr) {
        sessionStorage.removeItem("qs_syncing");
        console.warn("Cloud app-state sync failed (roster kept):", stateErr);
      }
    }

    markCloudSyncFresh();
    return { students, halaqat };
  } catch (e) {
    console.warn("Cloud sync failed, using local cache:", e);
    return null;
  }
}

function tokenOrThrow(): string {
  const t = getToken();
  if (!t) throw new Error("الجلسة منتهية — أعد تسجيل الدخول");
  return t;
}

export async function pushStudents(students: Student[]) {
  if (students.length === 0) {
    saveStudents(students);
    return;
  }
  await secureUpsertStudents({ data: { token: tokenOrThrow(), students: students.map(studentToRow) } });
  saveStudents(students);
}

export async function patchStudent(id: string, patch: Partial<Student>) {
  const row: Record<string, unknown> = {};
  if (patch.name !== undefined) row.name = patch.name;
  if (patch.halaqaId !== undefined) row.halaqa_id = patch.halaqaId;
  if (patch.nationalId !== undefined) row.national_id = patch.nationalId;
  if (patch.parentPhone !== undefined) row.parent_phone = patch.parentPhone;
  if (patch.studentPhone !== undefined) row.student_phone = patch.studentPhone ?? "";
  if (patch.level !== undefined) row.level = patch.level;
  if (patch.levelType !== undefined) row.level_type = patch.levelType;
  if (patch.instituteLevel !== undefined) row.institute_level = patch.instituteLevel ?? null;
  if (patch.phaseNumber !== undefined) row.phase_number = patch.phaseNumber ?? null;
  if ("assignedTo" in patch) row.assigned_to = patch.assignedTo ?? null;
  if ("assignedAssistantCode" in patch) row.assigned_assistant_code = patch.assignedAssistantCode ?? null;
  if ("memorized" in patch) row.memorized = patch.memorized ?? null;
  await securePatchStudent({ data: { token: tokenOrThrow(), id, patch: row } });
}

export async function deleteStudent(id: string) {
  await secureDeleteStudent({ data: { token: tokenOrThrow(), id } });
}

export async function pushHalaqat(halaqat: Halaqa[]) {
  if (halaqat.length === 0) {
    saveHalaqat(halaqat, { allowEmpty: true });
    return;
  }
  await secureUpsertHalaqat({ data: { token: tokenOrThrow(), halaqat: halaqat.map(halaqaToRow) } });
  saveHalaqat(halaqat);
}

export async function deleteHalaqa(id: number) {
  await secureDeleteHalaqa({ data: { token: tokenOrThrow(), id } });
}

export interface CloudRoleAccount {
  id: string;
  role: string;
  name: string;
  code: string;
  permissions: string[];
}

export async function loadRoleAccountsCloud(): Promise<CloudRoleAccount[]> {
  const rows = await secureListRoleAccounts({ data: { token: tokenOrThrow() } });
  return (rows ?? []) as CloudRoleAccount[];
}

export async function upsertRoleAccount(acc: {
  id?: string;
  role: string;
  name: string;
  code: string;
  permissions: string[];
}) {
  await secureUpsertRoleAccount({ data: { token: tokenOrThrow(), account: acc } });
}

export async function deleteRoleAccount(id: string) {
  await secureDeleteRoleAccount({ data: { token: tokenOrThrow(), id } });
}

export async function pushAppState(
  key: "grades" | "sard_queue" | "sard_history" | "academic_records" | "halaqa_programs" | "halaqa_program_grades" | "scientific_grades" | "message_templates" | "late_permissions" | "weekly_tests" | "weekly_tests_settings" | "staff_attendance" | "staff_attendance_settings" | "student_portal_settings" | "complex_features" | "push_notification_settings" | "tarbawi_program" | "financial_ledger" | typeof ABSENCE_ALERTS_APP_STATE_KEY,
  value: unknown,
) {
  await secureSetAppState({ data: { token: tokenOrThrow(), key, value } });
}

export async function fetchCloudGrades(): Promise<GradesStore> {
  return refreshConfirmedGrades();
}

export async function pushMergedGrades(_local: GradesStore): Promise<GradesStore> {
  return flushConfirmedGrades();
}

export async function pullMergedGrades(): Promise<GradesStore | null> {
  return getToken() ? refreshConfirmedGrades({ pollScientific: true }) : null;
}

let scientificPushQueue: Promise<unknown> = Promise.resolve();
let scientificConfigGeneration = 0;
let scientificDataGeneration = 0;

function enqueueScientificSave<T>(run: () => Promise<T>): Promise<T> {
  const next = scientificPushQueue.then(run, run);
  scientificPushQueue = next.catch(() => undefined);
  return next;
}

async function readScientificStore(token: string) {
  const rows = await secureListAppState({ data: { token, key: "scientific_grades" } });
  const row = rows.find((item) => item.key === "scientific_grades");
  if (!row?.revision || (row.value !== null && (typeof row.value !== "object" || Array.isArray(row.value)))) {
    throw new Error("تعذّر تأكيد سجل الدرجات العلمية قبل الحفظ");
  }
  return {
    revision: row.revision,
    value: (row.value ?? { configs: {}, data: {}, overrides: {} }) as import("./scientific-grades").ScientificGradesStore,
  };
}

export function refreshScientificFromCloud(token: string) {
  return enqueueScientificSave(async () => {
    const { value: confirmed } = await readScientificStore(token);
    if (getToken() !== token) return;
    const { loadScientificGradesStore, mergeScientificGradesStores, saveScientificGradesStore } = await import("./scientific-grades");
    if (getToken() !== token) return;
    const merged = mergeScientificGradesStores(loadScientificGradesStore(), confirmed);
    merged.configs = confirmed.configs ?? {};
    scientificDataGeneration++;
    saveScientificGradesStore(merged, { sync: false });
  });
}

export function pushScientificConfig(halaqaId: number, settings: import("./scientific-grades").ScientificGradesConfig) {
  const token = tokenOrThrow();
  return enqueueScientificSave(async () => {
    const { revision } = await readScientificStore(token);
    if (getToken() !== token) throw new Error("تغيّرت جلسة حفظ إعدادات البرنامج العلمي");
    const result = await secureSaveScientificConfig(token, revision, halaqaId, settings);
    if (!result.ok || getToken() !== token) throw new Error("لم تتأكد إعدادات البرنامج العلمي لهذه الجلسة");
    const { value: confirmed } = await readScientificStore(token);
    const { scientificConfigMatches } = await import("./scientific-grades");
    if (getToken() !== token || !scientificConfigMatches(settings, confirmed.configs?.[String(halaqaId)])) {
      throw new Error("لم تتطابق نقاط المعلم مع القراءة المؤكدة من الخادم؛ بقيت الإعدادات في نافذة التحرير للتحقق قبل إعادة الحفظ.");
    }
    scientificConfigGeneration++;
  });
}

export function saveTeacherScientificScore(
  location: ScientificScoreLocation,
  expected: ScientificScoreCell,
  value: string,
  entry: DayEntry,
) {
  const token = tokenOrThrow();
  return enqueueScientificSave(async () => {
    const {
      loadScientificGradesStore, mergeScientificGradesStores, readScientificScoreCell,
      resolveScientificScoreEdit, saveScientificGradesStore, writeScientificScoreCell,
    } = await import("./scientific-grades");
    const { value: cloud, revision } = await readScientificStore(token);
    if (getToken() !== token) throw new Error("تغيّرت جلسة حفظ الدرجات العلمية.");
    const current = readScientificScoreCell(cloud, location);
    const next = resolveScientificScoreEdit(cloud, location, value, entry);
    if (expected.overridden && String(expected.score).trim() === "" && value === "" && next.score === "") {
      throw new Error("لا توجد درجة تلقائية لهذا التسجيل بعد تحديث البيانات.");
    }
    const same = (a: ScientificScoreCell, b: ScientificScoreCell) =>
      a.score === b.score && a.overridden === b.overridden;
    const cacheConfirmed = (confirmed: typeof cloud) => {
      if (getToken() !== token) throw new Error("تغيّرت جلسة حفظ الدرجات العلمية.");
      const merged = mergeScientificGradesStores(loadScientificGradesStore(), confirmed);
      merged.configs = confirmed.configs ?? {};
      writeScientificScoreCell(merged, location, readScientificScoreCell(confirmed, location));
      scientificDataGeneration++;
      saveScientificGradesStore(merged, { sync: false });
    };

    if (same(current, next)) {
      cacheConfirmed(cloud);
      return;
    }
    if (!same(current, expected)) {
      cacheConfirmed(cloud);
      throw Object.assign(new Error("تغيّرت الدرجة أثناء التحرير. راجع القيمة المحفوظة قبل إعادة التعديل."), { status: 409 });
    }
    // Send only this edit on top of the latest server revision. Other cached cells are never uploaded here.
    writeScientificScoreCell(cloud, location, next);
    const result = await secureSaveScientificStore(token, revision, cloud).catch(async (error: unknown) => {
      if ((error as { status?: number } | null)?.status === 409) {
        await readScientificStore(token).then(({ value }) => cacheConfirmed(value)).catch(() => undefined);
      }
      throw error;
    });
    if (!result.ok || getToken() !== token) throw new Error("لم يتأكد حفظ الدرجة لهذه الجلسة.");
    const { value: confirmed } = await readScientificStore(token);
    cacheConfirmed(confirmed);
    if (!same(readScientificScoreCell(confirmed, location), next)) {
      throw Object.assign(new Error("تغيّرت الدرجة بعد الحفظ. راجع القيمة المحفوظة."), { status: 409 });
    }
  });
}

/** Upload local scientific grades after merging with the latest cloud copy. */
export async function pushMergedScientificGrades(
  local: import("./scientific-grades").ScientificGradesStore,
): Promise<import("./scientific-grades").ScientificGradesStore> {
  const token = tokenOrThrow();
  return enqueueScientificSave(async () => {
    const { mergeScientificGradesStores, saveScientificGradesStore } = await import("./scientific-grades");
    const { value: cloud, revision } = await readScientificStore(token);
    const merged = mergeScientificGradesStores(cloud, local);
    merged.configs = cloud.configs ?? {};
    if (getToken() !== token) throw new Error("تغيّرت جلسة حفظ الدرجات العلمية");
    await secureSaveScientificStore(token, revision, merged);
    if (getToken() !== token) return merged;
    const prev = sessionStorage.getItem("qs_syncing");
    sessionStorage.setItem("qs_syncing", "1");
    try {
      saveScientificGradesStore(merged);
    } finally {
      if (prev) sessionStorage.setItem("qs_syncing", prev);
      else sessionStorage.removeItem("qs_syncing");
    }
    return merged;
  });
}

export async function fetchCloudStaffCheckIns(): Promise<import("./staff-attendance").StaffCheckIn[]> {
  const rows = await secureListAppState({ data: { token: tokenOrThrow(), key: "staff_attendance" } });
  const row = rows.find((r) => r.key === "staff_attendance");
  if (!row?.value || !Array.isArray(row.value)) return [];
  return row.value as import("./staff-attendance").StaffCheckIn[];
}

let staffAttendancePushQueue: Promise<import("./staff-attendance").StaffCheckIn[]> = Promise.resolve([]);

/** Upload local staff check-ins after merging with the latest cloud copy. */
export async function fetchCloudFinancialLedger(): Promise<FinancialLedgerStore> {
  const rows = await secureListAppState({ data: { token: tokenOrThrow(), key: "financial_ledger" } });
  const row = rows.find((r) => r.key === "financial_ledger");
  if (!row?.value) return { entries: [] };
  return parseFinancialLedgerRaw(row.value);
}

let financialLedgerPushQueue: Promise<FinancialLedgerStore> = Promise.resolve({ entries: [] });

/** Upload local financial ledger after merging with the latest cloud copy. */
export async function pushMergedFinancialLedger(local: FinancialLedgerStore): Promise<FinancialLedgerStore> {
  const run = async (): Promise<FinancialLedgerStore> => {
    let cloud: FinancialLedgerStore = { entries: [] };
    try {
      cloud = await fetchCloudFinancialLedger();
    } catch {
      cloud = { entries: [] };
    }
    const { merged } = mergeFinancialLedgerStores(cloud, local);
    await secureSetAppState({ data: { token: tokenOrThrow(), key: "financial_ledger", value: merged } });
    const prev = sessionStorage.getItem("qs_syncing");
    sessionStorage.setItem("qs_syncing", "1");
    try {
      saveFinancialLedger(merged, { sync: false });
    } finally {
      if (prev) sessionStorage.setItem("qs_syncing", prev);
      else sessionStorage.removeItem("qs_syncing");
    }
    return merged;
  };
  const next = financialLedgerPushQueue.then(run, run);
  financialLedgerPushQueue = next.then(
    (v) => v,
    () => local,
  );
  return next;
}

export async function pushMergedStaffCheckIns(
  local: import("./staff-attendance").StaffCheckIn[],
): Promise<import("./staff-attendance").StaffCheckIn[]> {
  const run = async (): Promise<import("./staff-attendance").StaffCheckIn[]> => {
    const { mergeStaffCheckIns, saveStaffCheckIns } = await import("./staff-attendance");
    let cloud: import("./staff-attendance").StaffCheckIn[] = [];
    try {
      cloud = await fetchCloudStaffCheckIns();
    } catch {
      cloud = [];
    }
    const merged = mergeStaffCheckIns(cloud, local);
    await secureSetAppState({ data: { token: tokenOrThrow(), key: "staff_attendance", value: merged } });
    const prev = sessionStorage.getItem("qs_syncing");
    sessionStorage.setItem("qs_syncing", "1");
    try {
      saveStaffCheckIns(merged, { sync: false });
    } finally {
      if (prev) sessionStorage.setItem("qs_syncing", prev);
      else sessionStorage.removeItem("qs_syncing");
    }
    return merged;
  };
  const next = staffAttendancePushQueue.then(run, run);
  staffAttendancePushQueue = next.then(
    (v) => v,
    () => local,
  );
  return next;
}
