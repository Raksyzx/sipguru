import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

const baseUrl = process.env.SIPGURU_TEST_URL || "http://127.0.0.1:3001";
const cutoff = "2026-12-07T20:50:00+07:00";
let browser;
const session = (id = "active-1", overrides = {}) => ({
  attendance_log_id: id, schedule_id: "schedule-1", grade_name: "X RPL",
  subject_name: "Matematika", room_name: "Ruang A", start_time: "20:00:00",
  end_time: "21:00:00", checkin_time: "2026-12-07T20:00:30+07:00",
  checkout_time: null, duration_minutes: null, teaching_duration_minutes: null,
  checkout_available_at: cutoff, can_checkout: false, ...overrides,
});
const response = (sessions, serverTime = cutoff) => ({ server_time: serverTime, sessions });
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
async function until(predicate) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (predicate()) return;
    await delay(20);
  }
  assert.fail("Expected intercepted API request did not occur");
}

before(async () => {
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_EXECUTABLE || chromium.executablePath(),
    args: ["--no-sandbox"],
  });
});
after(async () => { await browser?.close(); });

async function dashboard(t, bodies, time = cutoff, checkoutResponses = []) {
  const context = await browser.newContext({ timezoneId: "Asia/Jakarta" });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.clock.install({ time: new Date(time) });
  await page.clock.pauseAt(new Date(time));
  await page.addInitScript(() => localStorage.setItem("sipguru-auth", JSON.stringify({
    state: { user: { id: "teacher-1", email: "guru@example.test", name: "Guru Uji", role: "teacher" },
      accessToken: "isolated-test-token", refreshToken: null, isLoading: false }, version: 0,
  })));
  const state = { requests: 0, delivered: 0, checkouts: [] };
  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith("/attendance/teaching-sessions")) {
      const index = state.requests++;
      const body = await (bodies[index] ?? bodies.at(-1));
      await route.fulfill({ status: 200, json: body });
      state.delivered++;
      return;
    }
    if (pathname.endsWith("/attendance/checkout")) {
      const body = route.request().postDataJSON();
      const index = state.checkouts.length;
      state.checkouts.push(body);
      if (checkoutResponses[index]) return route.fulfill(await checkoutResponses[index]);
      return route.fulfill({ status: 200, json: {
        ...session(body.attendance_log_id), checkout_time: cutoff,
        duration_minutes: 50, teaching_duration_minutes: 50, success: true, message: "OK",
      } });
    }
    const payloads = {
      "/api/teacher/history": { history: [] }, "/api/attendance/today": { submitted: false, logs: [] },
      "/api/teacher/leave": { leaves: [] }, "/api/teacher/my-schedules": { schedules: [] },
    };
    return route.fulfill({ status: 200, json: payloads[pathname] || {} });
  });
  await page.goto(`${baseUrl}/teacher/dashboard`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Refresh dashboard" }).waitFor();
  await until(() => state.requests > 0);
  return { page, state };
}
async function dispatch(page, sessions) {
  await page.evaluate((detail) => window.dispatchEvent(new CustomEvent("sipguru:teaching-sessions-update", { detail })), sessions);
}
const row = (page, id) => page.locator(`[data-teaching-session="${id}"]`);
async function settled(page) { await page.waitForLoadState("networkidle"); }

test("scan event displays immediately and delayed pre-scan response cannot overwrite it", async (t) => {
  const pending = deferred();
  const { page, state } = await dashboard(t, [pending.promise]);
  await dispatch(page, [session("fresh-scan")]);
  await row(page, "fresh-scan").waitFor();
  assert.equal(state.delivered, 0, "event must render before API response arrives");
  pending.resolve(response([session("stale-response")]));
  await settled(page);
  assert.equal(await row(page, "fresh-scan").count(), 1);
  assert.equal(await row(page, "stale-response").count(), 0);
});

test("checkout removes session; overlapping poll, later polls, stale events and remount cannot resurrect", async (t) => {
  const active = session("checkout-test");
  const pending = deferred();
  const { page, state } = await dashboard(t, [response([active]), pending.promise, response([active])]);
  await row(page, active.attendance_log_id).waitFor();
  await page.clock.fastForward(30000);
  await until(() => state.requests >= 2);
  await page.getByRole("button", { name: "Keluar dari X RPL - Matematika" }).click();
  await row(page, active.attendance_log_id).waitFor({ state: "detached" });
  assert.deepEqual(state.checkouts, [{ attendance_log_id: "checkout-test", schedule_id: "schedule-1" }]);
  pending.resolve(response([active]));
  await settled(page);
  assert.equal(await row(page, active.attendance_log_id).count(), 0, "overlapping poll must not resurrect");
  await page.clock.fastForward(30000);
  await until(() => state.requests >= 3);
  await settled(page);
  assert.equal(await row(page, active.attendance_log_id).count(), 0, "later stale poll must not resurrect");
  await dispatch(page, [active]);
  await settled(page);
  assert.equal(await row(page, active.attendance_log_id).count(), 0, "stale event must not resurrect");
  const beforeReload = state.requests;
  await page.reload();
  await until(() => state.requests > beforeReload);
  await settled(page);
  assert.equal(await row(page, active.attendance_log_id).count(), 0, "remount must retain checkout tombstone");
});

test("completed API sessions stay hidden", async (t) => {
  const completed = session("completed", { checkout_time: cutoff, teaching_duration_minutes: 50 });
  const { page } = await dashboard(t, [response([completed])]);
  await settled(page);
  assert.equal(await row(page, "completed").count(), 0);
});

test("only the selected checkout button shows saving while the request is pending", async (t) => {
  const first = session("checkout-first");
  const second = session("checkout-second", { schedule_id: "schedule-2", subject_name: "Jaringan" });
  const pending = deferred();
  const { page, state } = await dashboard(t, [response([first, second])], cutoff, [pending.promise]);
  t.after(() => pending.resolve({ status: 200, json: {
    ...first, checkout_time: cutoff, duration_minutes: 50, teaching_duration_minutes: 50,
  } }));
  await page.setViewportSize({ width: 390, height: 844 });
  const firstButton = row(page, first.attendance_log_id).getByRole("button");
  const secondButton = row(page, second.attendance_log_id).getByRole("button");
  await firstButton.click();
  await until(() => state.checkouts.length === 1);
  await page.waitForFunction(() => document.querySelector('[data-teaching-session="checkout-first"] button')?.getAttribute("aria-busy") === "true");
  assert.equal(await firstButton.textContent(), "Menyimpan…");
  assert.equal(await firstButton.isDisabled(), true);
  assert.equal(await secondButton.textContent(), "Keluar", "another row must not claim to be saving");
  assert.equal(await secondButton.getAttribute("aria-busy"), "false");
  assert.equal(await secondButton.isDisabled(), true, "keep the existing one-at-a-time checkout guard visible");
  await firstButton.evaluate((button) => button.click());
  await secondButton.evaluate((button) => button.click());
  assert.equal(state.checkouts.length, 1, "blocked clicks must not submit extra checkouts");
  pending.resolve({ status: 200, json: {
    ...first, checkout_time: cutoff, duration_minutes: 50, teaching_duration_minutes: 50,
  } });
  await row(page, first.attendance_log_id).waitFor({ state: "detached" });
  await page.waitForFunction(() => !document.querySelector('[data-teaching-session="checkout-second"] button')?.disabled);
  assert.equal(await secondButton.textContent(), "Keluar");
  assert.equal(await secondButton.getAttribute("aria-busy"), "false");
  await secondButton.click();
  await row(page, second.attendance_log_id).waitFor({ state: "detached" });
  assert.deepEqual(state.checkouts, [
    { attendance_log_id: first.attendance_log_id, schedule_id: first.schedule_id },
    { attendance_log_id: second.attendance_log_id, schedule_id: second.schedule_id },
  ]);
});

test("failed checkout resets the selected button and permits retry without changing other sessions", async (t) => {
  const first = session("failure-first");
  const second = session("failure-second", { schedule_id: "schedule-2", subject_name: "Jaringan" });
  const pending = deferred();
  const { page, state } = await dashboard(t, [response([first, second])], cutoff, [pending.promise]);
  t.after(() => pending.resolve({ status: 500, json: { detail: "Checkout gagal untuk pengujian" } }));
  await page.setViewportSize({ width: 390, height: 844 });
  const firstButton = row(page, first.attendance_log_id).getByRole("button");
  const secondButton = row(page, second.attendance_log_id).getByRole("button");
  await firstButton.click();
  await until(() => state.checkouts.length === 1);
  await page.waitForFunction(() => document.querySelector('[data-teaching-session="failure-first"] button')?.getAttribute("aria-busy") === "true");
  assert.equal(await firstButton.textContent(), "Menyimpan…");
  assert.equal(await secondButton.textContent(), "Keluar");
  assert.equal(await secondButton.getAttribute("aria-busy"), "false");
  pending.resolve({ status: 500, json: { detail: "Checkout gagal untuk pengujian" } });
  await page.getByRole("alert").filter({ hasText: "Checkout gagal untuk pengujian" }).waitFor();
  assert.equal(await firstButton.textContent(), "Keluar");
  assert.equal(await firstButton.getAttribute("aria-busy"), "false");
  assert.equal(await firstButton.isEnabled(), true);
  assert.equal(await secondButton.isEnabled(), true);
  assert.equal(await page.locator("[data-teaching-session]").count(), 2);
  await firstButton.click();
  await row(page, first.attendance_log_id).waitFor({ state: "detached" });
  assert.equal(await row(page, second.attendance_log_id).count(), 1);
  assert.deepEqual(state.checkouts, [
    { attendance_log_id: first.attendance_log_id, schedule_id: first.schedule_id },
    { attendance_log_id: first.attendance_log_id, schedule_id: first.schedule_id },
  ]);
});

test("checkout disabled at H-10 minus one second and enabled exactly H-10", async (t) => {
  const beforeCutoff = "2026-12-07T20:49:59+07:00";
  const { page } = await dashboard(t, [response([session("boundary")], beforeCutoff)], beforeCutoff);
  const button = row(page, "boundary").getByRole("button", { name: "Keluar dari X RPL - Matematika" });
  await button.waitFor();
  assert.equal(await button.isDisabled(), true);
  await page.clock.fastForward(999);
  assert.equal(await button.isDisabled(), true);
  await page.clock.fastForward(1);
  await page.waitForFunction(() => !document.querySelector('[data-teaching-session="boundary"] button')?.disabled);
  assert.equal(await button.isEnabled(), true);
});
