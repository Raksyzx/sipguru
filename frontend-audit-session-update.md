# Frontend Audit: Session Update Flow, Event/Poll Races, Checkout Reappearance

**Commit analyzed:** `e177cf1` (feat: tampilkan jadwal di "Jadwal Berjalan" langsung setelah presensi)  
**Audit scope:** Read-only inspection of attendance submission → session display flow  
**Files audited:**
- `frontend/src/components/AttendanceDialog.tsx`
- `frontend/src/pages/TeacherDashboard.tsx`
- `frontend/src/contexts/AttendanceContext.tsx`
- `frontend/src/lib/api.ts`
- `frontend/src/components/TeachingSessionRow.tsx`
- `frontend/src/types/teachingSession.ts`

---

## Executive Summary

**Primary defect:** "Jadwal Berjalan" empty after attendance submission caused by **race condition** between CustomEvent dispatch and listener registration.

**Secondary defect:** Completed sessions reappear after checkout due to **state replacement** from polling/event handlers overwriting local filter.

**Root cause:** Event-based update mechanism introduced in e177cf1 has no synchronization guarantee between AttendanceDialog dispatch and TeacherDashboard listener attachment.

---

## Defects (Severity-Ordered)

### RACE-001 — Event listener attached AFTER initial loadTeachingSessions call
**Severity:** HIGH  
**File:** `frontend/src/pages/TeacherDashboard.tsx`  
**Lines:** 276-298

```tsx
// Line 276-277: loadTeachingSessions() called FIRST
useEffect(() => {
  const controller = new AbortController();
  void loadTeachingSessions(controller.signal);  // ← Line 277: API call starts
  
  // Line 278-280: Polling setup
  const poll = window.setInterval(() => {
    if (!checkoutPending.current) void loadTeachingSessions(controller.signal);
  }, 30000);
  
  // ... tick interval ...
  
  // Line 284-290: Listener attached LATER
  const handleSessionsUpdate = (event: Event) => {
    const customEvent = event as CustomEvent<TeachingSession[]>;
    setTeachingSessions(customEvent.detail);  // ← Line 286: replaces entire array
    setSessionsError("");
    setSessionsLoading(false);
  };
  window.addEventListener("sipguru:teaching-sessions-update", handleSessionsUpdate as EventListener);  // ← Line 290
  
  // Cleanup
  return () => {
    controller.abort();
    window.clearInterval(poll);
    window.clearInterval(tick);
    window.removeEventListener("sipguru:teaching-sessions-update", handleSessionsUpdate as EventListener);
  };
}, [attendanceRevision, loadTeachingSessions]);
```

**Problem:** If AttendanceDialog dispatches event between lines 277 and 290 (race window ~1-3 lines of JS execution), the event is lost. Dashboard state remains empty.

**Trigger scenario:**
1. User scans QR → AttendanceDialog opens
2. Attendance submitted successfully
3. AttendanceDialog dispatches `sipguru:teaching-sessions-update` event (line 89)
4. TeacherDashboard useEffect runs: calls `loadTeachingSessions()` (line 277)
5. **Event dispatched BEFORE listener attached (line 290)**
6. Event lost → `teachingSessions` state remains `[]`
7. UI shows "Tidak ada jadwal berjalan saat ini."

---

### RACE-002 — CustomEvent dispatched before Dashboard listener exists
**Severity:** HIGH  
**File:** `frontend/src/components/AttendanceDialog.tsx`  
**Lines:** 88-91

```tsx
// Line 87-91: Event dispatched synchronously after API response
void api.get("/attendance/teaching-sessions").then((sessionsRes) => {
  const event = new CustomEvent("sipguru:teaching-sessions-update", { detail: sessionsRes.data.sessions || [] });
  window.dispatchEvent(event);  // ← Line 90: fires IMMEDIATELY
}).catch(() => {});
```

**Problem:** No guarantee TeacherDashboard's listener exists when this fires. Especially critical on **first attendance submission** when component just mounted.

**Compounding factor:** If API returns empty array (backend hasn't indexed new attendance yet), event overwrites local state with `[]`.

---

### FILTER-001 — Completed sessions may reappear if API returns them
**Severity:** MEDIUM  
**File:** `frontend/src/pages/TeacherDashboard.tsx`  
**Lines:** 216, 279, 286

```tsx
// Line 206-226: handleCheckout
const handleCheckout = async (session: TeachingSession) => {
  if (checkoutPending.current) return;
  checkoutPending.current = true;
  setCheckoutLoading(session.attendance_log_id);
  setCheckoutMessage("");
  setCheckoutError("");
  try {
    const result = await checkoutTeachingSession(session.attendance_log_id, session.schedule_id);
    ++sessionRequest.current;
    setSessionsLoading(false);
    setTeachingSessions(previous => previous.filter(item => item.attendance_log_id !== result.attendance_log_id));  // ← Line 216: filters out completed
    setCheckoutMessage(`Keluar berhasil. Durasi mengajar: ${result.duration_minutes} menit.`);
    void loadHistory();
  } catch (error: unknown) {
    // ... error handling ...
  } finally {
    checkoutPending.current = false;
    setCheckoutLoading(null);
  }
};
```

**Problem:** Local filter (line 216) is overwritten by:
- **Polling** (line 279): `void loadTeachingSessions(controller.signal)` replaces entire array
- **Event handler** (line 286): `setTeachingSessions(customEvent.detail)` replaces entire array

**Trigger scenario:**
1. User clicks "Keluar" → session filtered out locally (line 216)
2. 30s later, polling runs → API returns session (backend lag, no `checkout_time` filter)
3. `loadTeachingSessions` sets state: `setTeachingSessions(result.sessions)` (line 98)
4. Completed session **reappears** in UI

---

### POLL-001 — 30s polling interval creates stale data window
**Severity:** LOW  
**File:** `frontend/src/pages/TeacherDashboard.tsx`  
**Lines:** 278-280

```tsx
const poll = window.setInterval(() => {
  if (!checkoutPending.current) void loadTeachingSessions(controller.signal);  // ← Skipped during checkout
}, 30000);
```

**Problem:** 
- Polling skipped while `checkoutPending.current === true`
- User may see stale session list during/after checkout
- Combined with event race, creates inconsistent state

---

### STATE-001 — No deduplication by attendance_log_id
**Severity:** LOW  
**File:** `frontend/src/pages/TeacherDashboard.tsx`  
**Lines:** 286

```tsx
const handleSessionsUpdate = (event: Event) => {
  const customEvent = event as CustomEvent<TeachingSession[]>;
  setTeachingSessions(customEvent.detail);  // ← Direct replacement, no dedup
  setSessionsError("");
  setSessionsLoading(false);
};
```

**Problem:** If event fires twice (e.g., user submits attendance, refreshes, submits again) or API returns duplicates, no deduplication occurs.

---

### CONTEXT-001 — attendanceRevision triggers reload but not event sync
**Severity:** LOW  
**File:** `frontend/src/pages/TeacherDashboard.tsx`  
**Lines:** 65, 169, 186, 298

```tsx
// AttendanceContext.tsx line 24
const attendanceSubmitted = useCallback(() => setAttendanceRevision((value) => value + 1), []);

// TeacherDashboard.tsx line 169, 186
useEffect(() => {
  loadHistory();
}, [loadHistory, attendanceRevision]);  // ← Triggers history reload

useEffect(() => {
  // ...
  reloadLocation();
  return () => { cancelled = true; };
}, [reloadLocation, attendanceRevision]);  // ← Triggers location reload
```

**Problem:** `attendanceRevision` bump triggers `loadHistory()` and `reloadLocation()`, but session update relies on separate event mechanism. Inconsistent refresh patterns.

---

## Root Cause Analysis

### Why "Jadwal Berjalan" is empty after attendance

**Primary cause:** RACE-001 + RACE-002

```
Timeline of race condition:

T0: AttendanceDialog opens
T1: User scans QR code
T2: Attendance submitted successfully
T3: AttendanceDialog: api.get("/attendance/teaching-sessions") resolves
T4: AttendanceDialog: dispatches CustomEvent (line 90)
    ↓
    [RACE WINDOW: TeacherDashboard useEffect may not have attached listener yet]
    ↓
T5: TeacherDashboard useEffect runs:
    - Line 277: loadTeachingSessions() starts (async)
    - Line 290: addEventListener() attaches
    ↓
T6: Event already dispatched → LOST
T7: loadTeachingSessions resolves with [] (backend hasn't indexed yet)
T8: setTeachingSessions([]) → UI shows empty
```

**Secondary cause:** API returns empty array

If backend `/attendance/teaching-sessions` hasn't indexed the new attendance record yet (replication lag, eventual consistency), event payload is `[]`, overwriting any optimistic local state.

---

### Why completed sessions reappear after checkout

**Cause:** FILTER-001

```
Timeline:

T0: User clicks "Keluar" on Session A
T1: handleCheckout: API POST /attendance/checkout succeeds
T2: handleCheckout: setTeachingSessions(prev.filter(...)) → Session A removed
T3: UI shows empty "Jadwal Berjalan"
    ↓
    [30 seconds later]
    ↓
T4: Polling runs: loadTeachingSessions()
T5: API returns [Session A] (backend still shows it as active)
T6: setTeachingSessions([Session A]) → Session A reappears
```

**Backend assumption violation:** Frontend assumes API `/attendance/teaching-sessions` filters out completed sessions (`checkout_time IS NOT NULL`). If backend doesn't filter, completed sessions reappear.

---

## Recommended Fixes (For Parent Implementing)

### Fix RACE-001/RACE-002: Synchronize event dispatch

**Option A: Attach listener BEFORE initial load**
```tsx
// TeacherDashboard.tsx useEffect
useEffect(() => {
  const controller = new AbortController();
  
  // Attach listener FIRST
  const handleSessionsUpdate = (event: Event) => { /* ... */ };
  window.addEventListener("sipguru:teaching-sessions-update", handleSessionsUpdate as EventListener);
  
  // THEN load
  void loadTeachingSessions(controller.signal);
  
  // ... rest of setup ...
  
  return () => {
    controller.abort();
    window.clearInterval(poll);
    window.clearInterval(tick);
    window.removeEventListener("sipguru:teaching-sessions-update", handleSessionsUpdate as EventListener);
  };
}, [attendanceRevision, loadTeachingSessions]);
```

**Option B: Use React context/state instead of CustomEvent**
```tsx
// AttendanceContext.tsx
interface AttendanceContextValue {
  openAttendance: () => void;
  isAttendanceOpen: boolean;
  attendanceRevision: number;
  triggerSessionsRefresh: () => void;  // ← New callback
}

// TeacherDashboard.tsx
const { triggerSessionsRefresh } = useAttendance();
useEffect(() => {
  // Call triggerSessionsRefresh() instead of dispatching event
}, [triggerSessionsRefresh]);
```

**Option C: Optimistic update + event as confirmation**
```tsx
// AttendanceDialog.tsx
// Optimistically assume session will appear
onSuccess();  // Triggers attendanceRevision bump

// TeacherDashboard.tsx
// attendanceRevision triggers loadTeachingSessions() directly
useEffect(() => {
  void loadTeachingSessions();
}, [attendanceRevision]);
```

---

### Fix FILTER-001: Filter completed sessions locally

```tsx
// TeacherDashboard.tsx
const activeSessions = useMemo(() => 
  teachingSessions.filter(s => s.checkout_time === null),
  [teachingSessions]
);

// Render activeSessions instead of teachingSessions
{activeSessions.map(session => (
  <TeachingSessionRow key={session.attendance_log_id} {...} />
))}
```

**Alternative:** Backend must guarantee `/attendance/teaching-sessions` returns only active sessions (`WHERE checkout_time IS NULL`).

---

### Fix POLL-001: Immediate refresh after checkout

```tsx
// TeacherDashboard.tsx handleCheckout
const result = await checkoutTeachingSession(...);
void loadTeachingSessions();  // ← Immediate refresh, don't wait for poll
```

---

## Regression Tests to Add

### Test 1: Event listener exists before dispatch
```tsx
// tests/attendance-race.test.tsx
test('Jadwal Berjalan updates after attendance submission', async () => {
  // Mount TeacherDashboard
  render(<TeacherDashboard />);
  
  // Wait for initial load
  await waitFor(() => expect(screen.queryByText(/Memuat/i)).not.toBeInTheDocument());
  
  // Open attendance dialog
  const attendButton = screen.getByRole('button', { name: /Absen/i });
  attendButton.click();
  
  // Mock successful submission
  await waitFor(() => expect(mockPostAttendance).toHaveBeenCalled());
  
  // Verify session appears in "Jadwal Berjalan"
  await waitFor(() => {
    const section = screen.getByText('Jadwal Berjalan').closest('section');
    expect(section).toHaveTextContent('Grade 10 - Mathematics');
  });
});
```

### Test 2: Completed session doesn't reappear
```tsx
test('Completed session stays removed after checkout', async () => {
  render(<TeacherDashboard />);
  
  // Wait for session to appear
  const sessionRow = await screen.findByTestId('teaching-session-123');
  expect(sessionRow).toBeInTheDocument();
  
  // Click checkout
  const checkoutButton = screen.getByRole('button', { name: /Keluar/i });
  checkoutButton.click();
  
  // Wait for success message
  await waitFor(() => expect(screen.getByText(/Berhasil/i)).toBeInTheDocument());
  
  // Verify session removed
  expect(sessionRow).not.toBeInTheDocument();
  
  // Fast-forward 35 seconds (past polling interval)
  act(() => {
    vi.advanceTimersByTime(35000);
  });
  
  // Verify session STILL removed (doesn't reappear)
  expect(sessionRow).not.toBeInTheDocument();
});
```

### Test 3: Reload page after attendance
```tsx
test('Jadwal Berjalan persists after page reload post-attendance', async () => {
  // Submit attendance
  await submitAttendance();
  
  // Verify session appears
  await waitFor(() => expect(screen.getByText('Jadwal Berjalan')).toBeInTheDocument());
  
  // Simulate page reload
  window.location.reload();
  
  // Verify session still appears after reload
  await waitFor(() => {
    const section = screen.getByText('Jadwal Berjalan').closest('section');
    expect(section).toHaveTextContent('Grade 10 - Mathematics');
  });
});
```

### Test 4: Delayed polling consistency
```tsx
test('Multiple polling cycles maintain correct state', async () => {
  render(<TeacherDashboard />);
  
  // Wait for initial load
  await waitFor(() => expect(screen.queryByText(/Memuat/i)).not.toBeInTheDocument());
  
  // Fast-forward through 3 polling cycles
  act(() => {
    vi.advanceTimersByTime(90000);
  });
  
  // Verify no duplicate sessions
  const sessionRows = screen.getAllByTestId(/^teaching-session-/);
  const uniqueIds = new Set(sessionRows.map(r => r.dataset.teachingSession));
  expect(uniqueIds.size).toBe(sessionRows.length);
});
```

---

## Verification Checklist

- [ ] RACE-001: Listener attached before any loadTeachingSessions call
- [ ] RACE-002: Event dispatch waits for listener confirmation OR uses context callback
- [ ] FILTER-001: Completed sessions filtered locally (checkout_time !== null)
- [ ] POLL-001: Immediate refresh after checkout, not just 30s poll
- [ ] STATE-001: Deduplication by attendance_log_id before setState
- [ ] CONTEXT-001: attendanceRevision triggers session reload OR event mechanism unified

---

## Files Referenced (Precise Line Numbers)

| File | Lines | Description |
|------|-------|-------------|
| `AttendanceDialog.tsx` | 88-91 | CustomEvent dispatch |
| `AttendanceDialog.tsx` | 34-36 | submittingRef, scannedRef guards |
| `TeacherDashboard.tsx` | 276-298 | useEffect with listener setup |
| `TeacherDashboard.tsx` | 206-226 | handleCheckout implementation |
| `TeacherDashboard.tsx` | 216 | Session filter after checkout |
| `TeacherDashboard.tsx` | 278-280 | 30s polling interval |
| `TeacherDashboard.tsx` | 284-289 | Event handler (replaces state) |
| `TeacherDashboard.tsx` | 90-98 | loadTeachingSessions implementation |
| `AttendanceContext.tsx` | 24 | attendanceRevision bump |
| `api.ts` | 102-105 | getTeachingSessions API call |
| `TeachingSessionRow.tsx` | 19 | checkout_time null check |
| `teachingSession.ts` | 1-15 | TeachingSession type definition |

---

**Audit completed:** Read-only, no modifications made.  
**Parent action required:** Implement fixes for RACE-001/RACE-002 (HIGH), FILTER-001 (MEDIUM).
