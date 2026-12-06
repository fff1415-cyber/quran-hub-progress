const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { createReadStream } = require("node:fs");
const { createServer } = require("node:http");
const path = require("node:path");
const { chromium } = require(process.env.QHP_PLAYWRIGHT);

const root = path.resolve("dist/client");
const server = createServer((request, response) => {
  const pathname = new URL(request.url, "http://localhost").pathname;
  const file = pathname.startsWith("/assets/") ? path.resolve(root, "." + pathname) : path.join(root, "index.html");
  if (!file.startsWith(root + path.sep)) return response.writeHead(404).end();
  const types = { ".js": "application/javascript", ".css": "text/css", ".html": "text/html" };
  response.setHeader("Content-Type", types[path.extname(file)] || "application/octet-stream");
  createReadStream(file).on("error", () => response.writeHead(404).end()).pipe(response);
});

const start = new Date();
start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 7));
const iso = offset => new Date(start.valueOf() + offset * 86400000).toISOString().slice(0, 10);
const semester = { id: "fixture-term", name: "فصل تجربة", start_date: iso(0), weeks_count: 3, working_days: [0, 1, 2, 3, 4], excluded_dates: [] };
const weeks = Array.from({ length: semester.weeks_count }, (_, i) => ({
  week_number: i + 1, start_date: iso(7 * i), end_date: iso(7 * i + 6),
}));
const calendar = { known: true, active_semester_id: semester.id };
const students = Array.from({ length: 101 }, (_, i) => ({
  id: "fixture-" + i, name: "طالب تجربة " + i, halaqa_id: 2, complex_id: 1, level: "1", level_type: "gold",
}));
const grades = {
  "fixture-2": { 1: { days: { sun: { hifz: "one" } } } },
  "fixture-4": { 1: { days: { sun: { hifz: "one" } } } },
};
const scientific = {
  configs: { 1: { visible: false }, 2: {
    visible: true, fields: { attendance: true, hifz: true, rabt: true, muraja: true },
    defaultScores: { attendance: { present: "20", absent: "0" }, hifz: "20", rabt: "20", muraja: "20" },
  } },
  data: { 2: {
    "fixture-1": { 1: { sun: { attendance: "43" } } },
    "fixture-4": { 1: { sun: { hifz: 18 } } },
  } },
  overrides: { 2: {
    "fixture-1": { 1: { sun: { attendance: true } } },
    "fixture-2": { 1: { sun: { hifz: true } } },
  } },
};
const receipts = new Map();
const versions = {};
let revision = 0;
let scientificWrites = 0;
let deferredProjection = false;
let failedProjectionReads = 0;
let conflict = false;
let waitForProgramTab;
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const scoresFor = (student, week, day) => {
  const rows = scientific.data[2];
  rows[student] ??= {};
  rows[student][week] ??= {};
  return rows[student][week][day] ??= {};
};

async function run() {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({ headless: true, executablePath: process.env.QHP_CHROMIUM });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== base) return route.abort();
      if (url.pathname !== "/api/r.php") return route.continue();
      const endpoint = url.searchParams.get("path");
      const key = url.searchParams.get("key");
      let json = [];
      if (endpoint === "/tenant-info") json = { id: 1, name: "مجمع تجربة", subdomain: "mm", is_active: true };
      if (endpoint === "/students") json = students;
      if (endpoint === "/halaqat") json = [{ id: 2, name: "حلقة تجربة", complex_id: 1, is_talqeen: 0 }];
      if (endpoint === "/semesters/active") json = { semester, weeks };
      if (endpoint === "/plans/halaqa-status") json = { statuses: [] };
      if (endpoint === "/staff-tasks") json = { items: [], actorId: "fixture", roster: [] };
      if (endpoint === "/app-state" && request.method() === "GET") {
        const row = { key: "scientific_grades", value: scientific, revision: String(revision) };
        if (key === "grades" && url.searchParams.has("grade_protocol")) {
          const cursor = "fixture-" + receipts.size;
          const identity = { protocol: 1, context_complex_id: 1, cursor };
          json = url.searchParams.get("grade_cursor") === cursor ? { ...identity, unchanged: true }
            : { ...identity, value: grades, versions, calendar_context: calendar };
        } else if (key === "scientific_grades") {
          if (deferredProjection) {
            deferredProjection = false;
            failedProjectionReads++;
            return route.fulfill({ status: 503, json: { error: "fixture unavailable" } });
          }
          json = [row];
        } else if (!key) json = [row];
      }
      if (endpoint === "/app-state" && request.method() === "POST") {
        const body = request.postDataJSON();
        assert.equal(body.key, "grades");
        assert.equal(body.grade_write_protocol, 1);
        const packet = body.value;
        if (!receipts.has(packet.operation_id)) {
          if (waitForProgramTab && packet.changes.some(change => change.path[0] === "fixture-3")) {
            await waitForProgramTab;
            waitForProgramTab = undefined;
            deferredProjection = true;
          }
          assert.ok(packet.changes.length <= 100);
          for (const change of packet.changes) {
            const [student, week, scope, day, field] = change.path;
            assert.equal(scope, "days");
            grades[student] ??= {};
            grades[student][week] ??= { days: {} };
            const dayGrades = grades[student][week].days[day] ??= {};
            const previous = dayGrades[field];
            dayGrades[field] = change.next.value;
            versions[JSON.stringify(change.path)] = { direct_version: packet.operation_id, subtree_version: packet.operation_id };
            const overrides = scientific.overrides[2]?.[student]?.[week]?.[day];
            const cancelled = field === "attendance" && previous === "present" && change.next.value === "";
            if (cancelled && overrides) overrides[field] = false;
            if (!overrides?.[field]) {
              const next = change.next.value;
              scoresFor(student, week, day)[field] =
                ["present", "half", "one", "two", "pass"].includes(next) ? "20" : next === "absent" ? "0" : "";
              revision++;
            }
            if (student === "fixture-0" && day === "sun" && field === "attendance") deferredProjection = true;
          }
          receipts.set(packet.operation_id, packet.changes.length);
        }
        json = { ok: true, operation_id: packet.operation_id, input_sha256: digest(packet) };
      }
      if (endpoint === "/scientific-grades/store" && request.method() === "POST") {
        const body = request.postDataJSON();
        scientificWrites++;
        if (conflict) {
          conflict = false;
          return route.fulfill({ status: 409, json: { error: "fixture revision conflict" } });
        }
        assert.equal(body.scientific_base, String(revision));
        assert.equal(body.value.data[2]["fixture-1"][1].sun.attendance, "43", "stale neighboring cache must never be sent");
        Object.assign(scientific, body.value);
        revision++;
        json = { ok: true };
      }
      await route.fulfill({ json });
    });
    await context.addInitScript(() => {
      const token = btoa(JSON.stringify({ role: "manager", complexId: 1, accountId: "fixture", exp: Date.now() + 3600000 })) + ".fixture";
      localStorage.setItem("qs_token", token);
      localStorage.setItem("qs_role", "manager");
      localStorage.setItem("qs_account", "fixture");
      const key = "qshatawi_scientific_grades_v1";
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({
        configs: { 1: { visible: false } }, data: { 2: { "fixture-1": { 1: { sun: { attendance: "7" } } } } }, overrides: {},
      }));
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => { if (!error.message.includes("Minified React error #418")) errors.push(error.message); });
    const open = () => page.goto(base + "/mm/teacher?h=2&w=1");
    await Promise.all([
      page.waitForResponse(response => new URL(response.url()).searchParams.get("key") === "scientific_grades" && response.ok()),
      open(),
    ]);
    const student = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "طالب تجربة 0", exact: true }) });
    const attendance = student.locator("select").first();
    const score = student.locator("input").first();
    await attendance.waitFor({ timeout: 9000 }).catch(async error => {
      throw new Error((await page.locator("body").innerText()).slice(0, 650) + "\n" + errors.join("\n"), { cause: error });
    });
    assert.equal(receipts.size, 0);
    await attendance.selectOption("present");
    await page.waitForFunction(() => [...document.querySelectorAll("input")].some(input => input.placeholder === "20" && input.value === ""));
    await page.waitForFunction(() => [...document.querySelectorAll("input")].some(input => input.value === "20" && input.placeholder === "—"));
    assert.equal(failedProjectionReads, 1);

    await score.focus();
    await score.press("Tab");
    assert.equal(scientificWrites, 0, "focusing a score must not save it");
    await score.fill("١٧٫٥");
    await score.press("Enter");
    await page.waitForFunction(() => [...document.querySelectorAll("input")].some(input => input.value === "17.5" && !input.disabled));
    assert.equal(scoresFor("fixture-0", 1, "sun").attendance, "17.5");
    await page.reload();
    await score.waitFor();
    assert.equal(await score.inputValue(), "17.5");
    conflict = true;
    await score.fill("19");
    await score.press("Enter");
    await page.getByText("fixture revision conflict", { exact: true }).waitFor();
    assert.equal(scoresFor("fixture-0", 1, "sun").attendance, "17.5");
    await score.fill("");
    await score.press("Enter");
    await page.waitForFunction(() => [...document.querySelectorAll("input")].some(input => input.value === "20" && !input.disabled));
    assert.equal(scientific.overrides[2]["fixture-0"][1].sun.attendance, false);

    await student.getByTitle(/اضغط للتفعيل/).click();
    const remainingTasks = student.getByTitle(/اضغط للمجتاز/);
    await remainingTasks.first().click();
    await remainingTasks.first().click();
    await student.locator('input[value="20"]').nth(3).waitFor();
    assert.deepEqual(scoresFor("fixture-0", 1, "sun"), { attendance: "20", hifz: "20", rabt: "20", muraja: "20" });
    await page.reload();
    await student.locator('input[value="20"]').nth(3).waitFor();

    const priorReceipts = receipts.size;
    await page.getByRole("button", { name: "الاثنين", exact: true }).click();
    await page.getByRole("button", { name: "حضّر الكل", exact: true }).click();
    await page.getByText(/حُضّر 101 طالب/).waitFor();
    assert.deepEqual([...receipts.values()].slice(priorReceipts), [100, 1]);
    assert.equal(students.filter(s => grades[s.id]?.[1].days.mon.attendance === "present").length, 101);
    await page.getByRole("button", { name: "جدول", exact: true }).click();
    const row = page.getByRole("row").filter({ has: page.getByText("طالب تجربة 0", { exact: true }) });
    assert.equal(await row.locator("input").first().inputValue(), "20");
    for (const name of ["البرامج", "التربوي", "الاختبارات", "التحضير"]) {
      const tab = page.getByRole("tab", { name, exact: true });
      await tab.click();
      assert.equal(await tab.getAttribute("data-state"), "active");
    }
    assert.equal(receipts.size, priorReceipts + 2, "navigation must not enqueue preparation writes");
    assert.equal(scientificWrites, 3, "no additional scientific writes from reading or changing views");

    const legacyRow = page.getByRole("row").filter({ has: page.getByText("طالب تجربة 2", { exact: true }) });
    await legacyRow.getByRole("button", { name: "استعادة الدرجة التلقائية" }).waitFor();
    await page.getByRole("button", { name: "جوال", exact: true }).click();
    await page.getByRole("button", { name: "الأحد", exact: true }).click();
    const legacyCard = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "طالب تجربة 2", exact: true }) });
    const legacyScore = legacyCard.locator("input[inputmode=decimal]").nth(1);
    const restore = legacyCard.getByRole("button", { name: "استعادة الدرجة التلقائية" });
    await restore.waitFor();
    assert.equal(await legacyScore.inputValue(), "");
    assert.equal(await legacyScore.getAttribute("placeholder"), "20");
    assert.equal(scientificWrites, 3, "the expected grade is visible before an explicit recovery");
    await restore.click();
    await legacyCard.locator('input[value="20"]').waitFor();
    assert.equal(scientific.data[2]["fixture-2"][1].sun.hifz, "20");
    assert.equal(scientific.overrides[2]["fixture-2"][1].sun.hifz, false);
    assert.equal(scientificWrites, 4);
    assert.equal(receipts.size, priorReceipts + 2, "score recovery does not touch the preparation or plan");
    await page.reload();
    await legacyCard.locator('input[value="20"]').waitFor();
    assert.equal(await restore.count(), 0);

    let finishPreparation;
    waitForProgramTab = new Promise(resolve => { finishPreparation = resolve; });
    const transferCard = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "طالب تجربة 3", exact: true }) });
    const transferAttendance = transferCard.locator("select").first();
    const programsTab = page.getByRole("tab", { name: "البرامج", exact: true });
    const preparationTab = page.getByRole("tab", { name: "التحضير", exact: true });
    const programRow = page.getByRole("row").filter({ has: page.getByText("طالب تجربة 3", { exact: true }) });
    const programAttendance = programRow.getByRole("cell").nth(1);
    const programWeeklyTotal = programRow.getByRole("cell").nth(5);
    const exact = value => new RegExp("^" + value.replace(".", "\\.") + "$");
    const storedHifz = page.getByRole("row")
      .filter({ has: page.getByText("طالب تجربة 4", { exact: true }) }).getByRole("cell").nth(2);
    try {
      await transferAttendance.selectOption("present");
      await Promise.all([
        page.waitForResponse(response => new URL(response.url()).searchParams.get("key") === "scientific_grades" && response.ok()),
        programsTab.click(),
      ]);
      await programAttendance.waitFor({ timeout: 8000 });
      assert.equal(await programAttendance.innerText(), "20", "the other day's confirmed attendance is already counted");
      assert.equal(await storedHifz.innerText(), "18", "an older ring without defaults must not hide saved memorization points");
    } finally {
      finishPreparation();
    }
    await programAttendance.filter({ hasText: exact("40") }).waitFor({ timeout: 8000 });
    assert.equal(await programWeeklyTotal.innerText(), "40");

    await preparationTab.click();
    const transferScore = transferCard.locator("input[inputmode=decimal]").first();
    await transferScore.fill("17.5");
    await programsTab.click();
    await programAttendance.filter({ hasText: exact("37.5") }).waitFor({ timeout: 8000 });
    assert.equal(await programWeeklyTotal.innerText(), "37.5");
    await page.reload();
    await programAttendance.filter({ hasText: exact("37.5") }).waitFor({ timeout: 8000 });
    await preparationTab.click();
    await transferAttendance.selectOption("");
    await programsTab.click();
    await programAttendance.filter({ hasText: exact("20") }).waitFor({ timeout: 8000 });
    assert.equal(await programWeeklyTotal.innerText(), "20");
    assert.equal(await storedHifz.innerText(), "18");
    assert.equal(scientific.configs[1].defaultScores, undefined, "reading must not rewrite another ring's settings");

    assert.deepEqual(errors, []);
    console.log("PASS: grade entry, legacy score recovery, and scientific program totals after immediate tab switch, edit, reload and cancellation");
  } finally { await browser.close(); }
}

run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => server.close());
