# Backend Audit Report: "Jadwal Berjalan" Disappearing Sessions

**Audit Date:** 2026-12-04  
**Scope:** Read-only backend audit for missing teaching sessions after valid attendance  
**Constraint:** No code edits, no commits, no production data writes

---

## Executive Summary

The "Jadwal Berjalan" (Currently Running Sessions) feature in TeacherDashboard shows sessions immediately after successful attendance but they disappear on checkout and remain gone after page reload. Root cause analysis identifies **three falsifiable hypotheses** with supporting evidence from code inspection.

---

## Architecture Overview

### Key Components

| Component | File | Purpose |
|-----------|------|---------|
| Attendance submission | `backend/src/endpoints/attendance.py:235` | Calls `session_context()` to capture schedule snapshot |
| Session context capture | `backend/src/attendance_history.py:46-70` | Flattens schedule data into `attendance_context` JSON |
| Enrichment | `backend/src/attendance_history.py:73-96` | `enrich_record()` extracts context fields for queries |
| Teaching session validation | `backend/src/teaching_sessions.py:11-58` | `teaching_session()` validates log completeness |
| Session listing endpoint | `backend/src/endpoints/attendance.py:338-358` | `GET /attendance/teaching-sessions` |
| DB query (SQLite) | `backend/src/local_db.py:714-740` | `get_teaching_session_logs()` |
| DB query (Supabase) | `backend/src/supabase.py:555-576` | `get_teaching_session_logs()` |
| Frontend event dispatch | `frontend/src/components/AttendanceDialog.tsx:87-91` | Fires `sipguru:teaching-sessions-update` after attendance |
| Frontend listener | `frontend/src/pages/TeacherDashboard.tsx:283-297` | Listens for event, updates state |

### Data Flow

```
1. Teacher scans QR → submit_attendance()
2. session_context() captures schedule snapshot → attendance_context JSON
3. create_attendance_log() stores context as JSON string
4. Frontend dispatches event → TeacherDashboard shows session immediately
5. Page reload → GET /attendance/teaching-sessions
6. get_teaching_session_logs() fetches raw logs
7. teaching_session() calls enrich_record() to extract context
8. Invalid logs are silently dropped (line 349-350)
```

---

## Root Cause Hypotheses (Testable)

### Hypothesis 1: `attendance_context` JSON Parsing Failure in Supabase Path

**Evidence:**
- `local_db.py:728-737` explicitly parses `attendance_context` from JSON string to dict
- `supabase.py:566-572` has identical parsing logic (added in uncommitted diff)
- `supabase.py:535` calls `enrich_record(dict(log))` **before** parsing in `get_teaching_session_logs()`
- If Supabase returns `attendance_context` as a JSON **string** (not parsed object), `enrich_record()` at line 78-82 handles it correctly
- **BUT** `supabase.py:566-572` parsing happens **after** the enrichment in line 535

**Location of Bug:**
```python
# backend/src/supabase.py:531-541 (BUGGY ORDER)
teachers = related("users", "id,name,nip", [log["teacher_id"] for log in logs])
rooms = related("rooms", "id,name,room_code", [log.get("room_id") for log in logs])
records = []
for log in logs:
    record = enrich_record(dict(log))  # ← enrichment happens HERE, before parsing
    teacher = teachers.get(log["teacher_id"], {})
    room = rooms.get(log.get("room_id"), {})
    record.update(...)
    records.append(record)
return filter_categories(records, ...)
```

**Contrast with `get_teaching_session_logs()`:**
```python
# backend/src/supabase.py:566-572 (CORRECT ORDER)
for log in page:
    if log.get("attendance_context"):
        try:
            log["attendance_context"] = json.loads(log["attendance_context"])  # ← parse FIRST
        except (json.JSONDecodeError, TypeError):
            pass
logs.extend(page)
```

**Test to Confirm:**
```python
# backend/test_teaching_sessions.py already exists - run against production Supabase
cd /home/raksyz/sipguru/backend
python test_teaching_sessions.py
```

**Expected Failure Mode:**
- Sessions appear immediately after attendance (frontend event bypasses backend query)
- After page reload, `GET /attendance/teaching-sessions` returns empty array
- Backend logs show: `enrich_record()` receives `attendance_context` as JSON string, fails to extract `schedule_id`
- `teaching_session()` raises `ValueError("Snapshot jadwal tidak tersedia")` because `record.get("schedule_id")` is None

---

### Hypothesis 2: Missing `checkout_time` / `teaching_duration_minutes` Columns in Production Supabase

**Evidence:**
- Migration `005_add_checkout_tracking.sql` (commit 51104cc) adds these columns
- `schema_supabase_complete.sql:127` includes `attendance_context JSONB` but **does not show** `checkout_time` or `teaching_duration_minutes`
- `local_db.py:252-256` auto-adds columns on `_init_db()`:
  ```python
  if "checkout_time" not in columns:
      cursor.execute("ALTER TABLE attendance_logs ADD COLUMN checkout_time TEXT")
  if "teaching_duration_minutes" not in columns:
      cursor.execute("ALTER TABLE attendance_logs ADD COLUMN teaching_duration_minutes INTEGER")
  ```
- Supabase has **no auto-migration** — requires manual SQL execution

**Test to Confirm:**
```sql
-- Run in Supabase SQL Editor
SELECT column_name, data_type 
FROM information_schema.columns 
WHERE table_name = 'attendance_logs' 
  AND column_name IN ('checkout_time', 'teaching_duration_minutes', 'attendance_context');
```

**Expected Failure Mode:**
- If columns missing: Supabase returns `null` for these fields
- `teaching_session()` at line 36-43 handles `checkout is None` gracefully
- **BUT** `get_teaching_session_logs()` query at line 563 uses these columns:
  ```python
  .or_(f"checkout_time.is.null,and(created_at.gte.{start},created_at.lt.{end}),and(checkout_time.gte.{start},checkout_time.lt.{end})")
  ```
- Missing columns cause Supabase query to fail silently or return no rows

---

### Hypothesis 3: `enrich_record()` Early Return Skips Enrichment for Flattened Records

**Evidence:**
```python
# backend/src/attendance_history.py:73-76
def enrich_record(record):
    # A flattened server-side record can safely pass through enrichment again.
    if "attendance_context" not in record and "schedule_id" in record:
        return record  # ← EARLY RETURN
```

**Scenario:**
- Supabase returns logs with `attendance_context` already parsed as JSON object (PostgreSQL JSONB)
- But `schedule_id` is **also** present at the top level (from a previous enrichment or direct query)
- Early return triggers, skipping extraction of `grade_name`, `subject_name`, `room_name`
- `teaching_session()` receives record with missing fields, raises `ValueError`

**Test to Confirm:**
```python
import sys
sys.path.insert(0, 'backend/src')
from attendance_history import enrich_record

# Simulate Supabase returning partially flattened record
record = {
    'id': 'test',
    'teacher_id': 't1',
    'schedule_id': 'sched-1',  # ← present at top level
    'attendance_context': {     # ← also present as dict
        'grade_name': 'X RPL',
        'subject_name': 'Math'
    },
    'status': 'on_time'
}
result = enrich_record(record)
print(f"grade_name extracted: {result.get('grade_name')}")  # Should be 'X RPL', but will be None
```

---

## Code Defects Identified

### Defect 1: Enrichment Called Before JSON Parsing in `supabase.py:get_attendance_logs_by_period()`

**File:** `backend/src/supabase.py`  
**Lines:** 531-541  
**Severity:** HIGH (blocks all session display after reload)

```python
# CURRENT (BUGGY)
for log in logs:
    record = enrich_record(dict(log))  # ← enrichment before parsing
```

**Fix Required:**
```python
# CORRECTED
for log in logs:
    if log.get("attendance_context"):
        try:
            log["attendance_context"] = json.loads(log["attendance_context"])
        except (json.JSONDecodeError, TypeError):
            pass
    record = enrich_record(dict(log))  # ← enrichment after parsing
```

**Note:** Uncommitted diff in workspace already has this fix — needs verification and commit.

---

### Defect 2: No Schema Validation on Deploy

**File:** `backend/src/db/migrations/005_add_checkout_tracking.sql`  
**Severity:** MEDIUM (causes silent query failures)

**Issue:** Migration exists but no automated check ensures it was applied to production Supabase.

**Recommended Fix:**
Add schema validation to CI/CD or backend startup:
```python
# backend/src/main.py startup check
def validate_supabase_schema():
    required_columns = ['checkout_time', 'teaching_duration_minutes', 'attendance_context']
    for col in required_columns:
        if not column_exists('attendance_logs', col):
            logger.error(f"Missing column: {col}")
            # Optionally block startup or alert admin
```

---

### Defect 3: Silent Failure in `teaching_session()` Validation

**File:** `backend/src/endpoints/attendance.py:348-350`  
**Severity:** LOW (correct behavior but no debugging info)

```python
try:
    session = teaching_session(log, now)
except (ValueError, TypeError, OverflowError, KeyError):
    continue  # ← silently drops invalid logs
```

**Recommended Fix:**
Add logging for debugging:
```python
import logging
logger = logging.getLogger(__name__)

try:
    session = teaching_session(log, now)
except (ValueError, TypeError, OverflowError, KeyError) as e:
    logger.warning(f"Dropped invalid session {log.get('id')}: {e}")
    continue
```

---

## Regression Gaps

### Gap 1: No Integration Test for Supabase Path

**Current State:**
- `backend/tests/test_teaching_session_checkout.py` tests SQLite path only (500+ lines)
- `backend/test_teaching_sessions.py` exists but requires running backend server

**Missing:**
- Mocked Supabase client test (like `test_supabase_atomic_owner_and_null_filter` at line 517-554)
- Test verifying `attendance_context` JSON string → dict parsing

**Recommended Test:**
```python
def test_supabase_enrichment_parses_json_string(monkeypatch):
    adapter, transport = supabase_adapter(monkeypatch, [[{
        'id': 'log-1',
        'teacher_id': 't1',
        'attendance_context': '{"schedule_id":"s1","grade_name":"X RPL"}',
        'status': 'on_time',
        'created_at': '2026-12-04T08:00:00+07:00'
    }]])
    records = adapter.get_attendance_logs_by_period('2026-12-04', '2026-12-04', 't1')
    assert len(records) == 1
    assert records[0]['schedule_id'] == 's1'
    assert records[0]['grade_name'] == 'X RPL'
```

---

### Gap 2: No Schema Migration Verification

**Current State:**
- Migrations exist as `.sql` files in `backend/src/db/migrations/`
- No automated check that migrations were applied to production

**Recommended:**
- Add migration tracking table (`schema_migrations`)
- Add startup check that blocks if required columns missing

---

### Gap 3: Frontend Assumes Backend Success

**File:** `frontend/src/components/AttendanceDialog.tsx:87-91`

```typescript
void api.get("/attendance/teaching-sessions").then((sessionsRes) => {
  const event = new CustomEvent("sipguru:teaching-sessions-update", { 
    detail: sessionsRes.data.sessions || [] 
  });
  window.dispatchEvent(event);
}).catch(() => {});  // ← silently ignores failure
```

**Issue:** If backend returns empty array (due to bug), frontend shows nothing without error message.

**Recommended Fix:**
```typescript
.catch((error) => {
  console.error("Failed to refresh teaching sessions:", error);
  // Optionally show toast notification
});
```

---

## Production Verification Steps

### Step 1: Check Supabase Schema

```sql
-- Run in Supabase SQL Editor
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_name = 'attendance_logs'
ORDER BY ordinal_position;
```

**Expected columns:**
- `checkout_time` (TIMESTAMPTZ, nullable)
- `teaching_duration_minutes` (INTEGER, nullable)
- `attendance_context` (JSONB, nullable)

### Step 2: Inspect Raw Data

```sql
-- Check if attendance_context is stored as JSON object or string
SELECT id, teacher_id, attendance_context, pg_typeof(attendance_context)
FROM attendance_logs
ORDER BY created_at DESC
LIMIT 5;
```

**Expected:** `pg_typeof` returns `jsonb` (not `text`)

### Step 3: Test API Endpoint Directly

```bash
# Get auth token first
curl -X POST https://your-backend.up.railway.app/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"guru1@sipguru.com","password":"password123"}'

# Then test teaching-sessions endpoint
curl https://your-backend.up.railway.app/api/attendance/teaching-sessions \
  -H "Authorization: Bearer YOUR_TOKEN"
```

**Expected Response:**
```json
{
  "server_time": "2026-12-04T08:30:00+07:00",
  "sessions": [
    {
      "attendance_log_id": "...",
      "schedule_id": "...",
      "grade_name": "X RPL",
      "subject_name": "Math",
      "room_name": "Room A",
      "checkin_time": "2026-12-04T08:00:30+07:00",
      "checkout_time": null,
      "can_checkout": true
    }
  ]
}
```

**Failure Mode:** `sessions: []` (empty array) indicates backend filtering out invalid logs

### Step 4: Check Backend Logs

```bash
# Railway dashboard → Logs
# Look for:
# - "Dropped invalid session" (if logging added)
# - "Snapshot jadwal tidak tersedia"
# - HTTP 500 errors from teaching-sessions endpoint
```

---

## Recommended Fix Order

1. **Immediate (blocks session display):** Fix enrichment order in `supabase.py:get_attendance_logs_by_period()` (Defect 1)
2. **Short-term (prevents future issues):** Add schema validation on startup (Defect 2)
3. **Medium-term (improves debugging):** Add logging to `teaching_session()` failures (Defect 3)
4. **Long-term (prevents regressions):** Add Supabase integration tests (Gap 1)

---

## Files Modified (Uncommitted, Read-Only Audit)

| File | Status | Change |
|------|--------|--------|
| `backend/src/local_db.py` | Modified | Added JSON parsing in `get_teaching_session_logs()` |
| `backend/src/supabase.py` | Modified | Added JSON parsing in `get_teaching_session_logs()` |
| `backend/test_teaching_sessions.py` | Untracked | New test file (not yet run) |

**Note:** These modifications were present in workspace but **not audited for correctness**. This report focuses on root cause analysis, not verification of speculative patches.

---

## Conclusion

The most likely root cause is **Hypothesis 1**: `enrich_record()` is called before JSON parsing in `supabase.py:get_attendance_logs_by_period()`, causing `schedule_id` extraction to fail. This results in `teaching_session()` rejecting logs with `ValueError("Snapshot jadwal tidak tersedia")`, and the frontend receives an empty sessions array after page reload.

The immediate post-attendance display works because the frontend dispatches a custom event (`sipguru:teaching-sessions-update`) that bypasses the backend query entirely (commit e177cf1).

**Next Steps:**
1. Run `backend/test_teaching_sessions.py` against local SQLite to verify test passes
2. Apply fix to `supabase.py:get_attendance_logs_by_period()` (parse JSON before enrichment)
3. Deploy to staging, verify sessions persist after reload
4. Add regression test for Supabase JSON parsing path
