"""Offline endpoint integration against an isolated, real SQLite database."""
from datetime import datetime, timedelta, timezone
import importlib
import json
from pathlib import Path
import socket
import sqlite3
import tempfile

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from src.local_db import LocalDBClient

WIB = timezone(timedelta(hours=7))
SCRATCH = Path("/home/raksyz/.hermes/cache/scratch")


@pytest.fixture(autouse=True)
def forbid_network(monkeypatch):
    def denied(*args, **kwargs):
        raise AssertionError("Network access is forbidden in backend tests")
    monkeypatch.setattr(socket.socket, "connect", denied)
    monkeypatch.setattr(socket, "create_connection", denied)


@pytest.fixture
def database():
    with tempfile.TemporaryDirectory(prefix="checkout-", dir=SCRATCH) as directory:
        db = LocalDBClient.__new__(LocalDBClient)
        db.db_path = Path(directory) / "test.sqlite"
        db._init_db()
        yield db


@pytest.fixture
def api(database, monkeypatch):
    import src.database as db_module
    monkeypatch.setattr(db_module, "get_db", lambda: database)
    attendance = importlib.import_module("src.endpoints.attendance")
    monkeypatch.setattr(attendance, "db", database)
    clock = [datetime(2026, 12, 3, 20, 50, tzinfo=WIB)]

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return clock[0].astimezone(tz) if tz else clock[0].replace(tzinfo=None)

    monkeypatch.setattr(attendance, "datetime", Clock)
    app = FastAPI()
    app.include_router(attendance.router, prefix="/attendance")
    app.dependency_overrides[attendance.get_current_user] = lambda: {
        "user_id": "teacher-1", "role": "teacher",
    }
    with TestClient(app) as client:
        yield client, database, clock, app


def entry(db, log_id="entry-1", *, teacher_id="teacher-1",
          created_at="2026-12-03T20:00:30+07:00", status="on_time",
          context=None, checkout_time=None, minutes=None):
    if context is None:
        context = {
            "schedule_id": "schedule-1", "token_type": "entry",
            "start_time": "20:00", "end_time": "21:00",
            "grade_name": "X RPL", "subject_name": "Math", "room_name": "Room A",
        }
    if not isinstance(context, str):
        context = json.dumps(context)
    with sqlite3.connect(db.db_path) as conn:
        conn.execute("""
            INSERT INTO attendance_logs
            (id, teacher_id, room_id, status, created_at, attendance_context)
            VALUES (?, ?, 'room-1', ?, ?, ?)
        """, (log_id, teacher_id, status, created_at, context))
        if checkout_time is not None:
            conn.execute("""UPDATE attendance_logs SET checkout_time = ?,
                         teaching_duration_minutes = ? WHERE id = ?""",
                         (checkout_time, minutes, log_id))
    return log_id


def schedule(db, sched_id="schedule-1", teacher_id="teacher-1",
             start_time="20:00", end_time="21:00"):
    with sqlite3.connect(db.db_path) as conn:
        conn.execute("""
            INSERT OR REPLACE INTO grade_schedules
            (id, grade_id, subject_id, teacher_id, day_of_week, start_time, end_time, room_id)
            VALUES (?, 'grade-1', 'subject-1', ?, 'Kamis', ?, ?, 'room-1')
        """, (sched_id, teacher_id, start_time, end_time))
    return sched_id


class TestCheckoutTiming:
    """END-10 rule: checkout allowed from 10 min before end, usable after end including midnight."""

    def test_checkout_rejected_before_end_minus_10(self, api):
        """20:49 for 21:00 end should be rejected."""
        client, db, clock, _ = api
        schedule(db)
        entry(db, created_at="2026-12-03T19:59:30+07:00")
        clock[0] = datetime(2026, 12, 3, 20, 49, tzinfo=WIB)
        response = client.post("/attendance/checkout", json={"attendance_log_id": "entry-1"})
        assert response.status_code == 400, response.text
        assert "belum tersedia" in response.json()["detail"]

    def test_checkout_at_end_minus_ten_uses_server_time(self, api):
        """20:50 for 21:00 end should be accepted."""
        client, db, clock, _ = api
        schedule(db)
        entry(db)
        response = client.post("/attendance/checkout", json={"attendance_log_id": "entry-1"})
        assert response.status_code == 200, response.text
        result = response.json()
        assert result["checkout_time"] == clock[0].isoformat()
        assert result["duration_minutes"] == 49
        assert result["attendance_log_id"] == "entry-1"
        assert result["success"] is True
        with sqlite3.connect(db.db_path) as conn:
            row = conn.execute("SELECT checkout_time, teaching_duration_minutes FROM attendance_logs").fetchone()
        assert row == (clock[0].isoformat(), 49)

    def test_checkout_at_end_time_accepted(self, api):
        """Checkout at exactly end time (21:00) should be accepted."""
        client, db, clock, _ = api
        schedule(db)
        entry(db)
        clock[0] = datetime(2026, 12, 3, 21, 0, tzinfo=WIB)
        response = client.post("/attendance/checkout", json={"attendance_log_id": "entry-1"})
        assert response.status_code == 200, response.text
        assert response.json()["duration_minutes"] == 59

    def test_checkout_after_end_accepted(self, api):
        """Checkout after end time (21:15) should be accepted, but duration capped at end_time."""
        client, db, clock, _ = api
        schedule(db)
        entry(db)
        clock[0] = datetime(2026, 12, 3, 21, 15, tzinfo=WIB)
        response = client.post("/attendance/checkout", json={"attendance_log_id": "entry-1"})
        assert response.status_code == 200, response.text
        # Duration capped at end_time (21:00 - 20:00 = 59 menit), bukan 21:15 - 20:00 = 74 menit
        assert response.json()["duration_minutes"] == 59

    def test_checkout_after_midnight_accepted(self, api):
        """Checkout after midnight (next day 00:30) for evening class should be accepted, duration capped at end_time."""
        client, db, clock, _ = api
        schedule(db, end_time="23:30")
        entry(db, created_at="2026-12-03T22:00:30+07:00",
              context={"schedule_id": "schedule-1", "token_type": "entry",
                       "start_time": "22:00", "end_time": "23:30",
                       "grade_name": "X RPL", "subject_name": "Math", "room_name": "Room A"})
        clock[0] = datetime(2026, 12, 4, 0, 30, tzinfo=WIB)
        response = client.post("/attendance/checkout", json={"attendance_log_id": "entry-1"})
        assert response.status_code == 200, response.text
        # Duration capped at end_time (23:30 - 22:00 = 89 menit), bukan 00:30 - 22:00 = 149 menit
        assert response.json()["duration_minutes"] == 89


class TestOwnerValidation:
    """Only the teacher who checked in can checkout."""

    def test_checkout_owner_ok(self, api):
        client, db, clock, _ = api
        schedule(db)
        entry(db, teacher_id="teacher-1")
        response = client.post("/attendance/checkout", json={"attendance_log_id": "entry-1"})
        assert response.status_code == 200

    def test_checkout_wrong_owner_rejected(self, api):
        client, db, clock, _ = api
        schedule(db, teacher_id="teacher-2")
        entry(db, teacher_id="teacher-2")
        app = FastAPI()
        app.include_router(importlib.import_module("src.endpoints.attendance").router, prefix="/attendance")
        app.dependency_overrides[importlib.import_module("src.endpoints.attendance").get_current_user] = lambda: {
            "user_id": "teacher-1", "role": "teacher",
        }
        with TestClient(app) as client2:
            response = client2.post("/attendance/checkout", json={"attendance_log_id": "entry-1"})
        assert response.status_code == 403


class TestIdempotency:
    """Duplicate retry returns original result without overwrite."""

    def test_checkout_duplicate_returns_original(self, api):
        client, db, clock, _ = api
        schedule(db)
        entry(db)
        response1 = client.post("/attendance/checkout", json={"attendance_log_id": "entry-1"})
        assert response1.status_code == 200
        result1 = response1.json()
        response2 = client.post("/attendance/checkout", json={"attendance_log_id": "entry-1"})
        assert response2.status_code == 200
        result2 = response2.json()
        assert result1["checkout_time"] == result2["checkout_time"]
        assert result1["duration_minutes"] == result2["duration_minutes"]
        with sqlite3.connect(db.db_path) as conn:
            rows = conn.execute("SELECT COUNT(*) FROM attendance_logs WHERE checkout_time IS NOT NULL").fetchone()
        assert rows[0] == 1


class TestScheduleMismatch:
    """schedule_id in request must match attendance_context."""

    def test_checkout_schedule_match_ok(self, api):
        client, db, clock, _ = api
        schedule(db, "schedule-1")
        entry(db, context={"schedule_id": "schedule-1", "token_type": "entry",
                           "start_time": "20:00", "end_time": "21:00",
                           "grade_name": "X RPL", "subject_name": "Math", "room_name": "Room A"})
        response = client.post("/attendance/checkout", json={
            "attendance_log_id": "entry-1", "schedule_id": "schedule-1"
        })
        assert response.status_code == 200

    def test_checkout_schedule_mismatch_rejected(self, api):
        client, db, clock, _ = api
        schedule(db, "schedule-1")
        schedule(db, "schedule-2", end_time="22:00")
        entry(db, context={"schedule_id": "schedule-1", "token_type": "entry",
                           "start_time": "20:00", "end_time": "21:00",
                           "grade_name": "X RPL", "subject_name": "Math", "room_name": "Room A"})
        response = client.post("/attendance/checkout", json={
            "attendance_log_id": "entry-1", "schedule_id": "schedule-2"
        })
        assert response.status_code == 400


class TestImmutableSnapshot:
    """Checkout time snapshot unaffected by schedule edits/deletion."""

    def test_checkout_snapshot_unaffected_schedule_edit(self, api):
        client, db, clock, _ = api
        schedule(db, end_time="21:00")
        entry(db, created_at="2026-12-03T20:00:30+07:00",
              context={"schedule_id": "schedule-1", "token_type": "entry",
                       "start_time": "20:00", "end_time": "21:00",
                       "grade_name": "X RPL", "subject_name": "Math", "room_name": "Room A"})
        # Edit schedule end time
        with sqlite3.connect(db.db_path) as conn:
            conn.execute("UPDATE grade_schedules SET end_time = '22:00' WHERE id = 'schedule-1'")
        clock[0] = datetime(2026, 12, 3, 20, 50, tzinfo=WIB)
        response = client.post("/attendance/checkout", json={"attendance_log_id": "entry-1"})
        assert response.status_code == 200
        assert response.json()["duration_minutes"] == 49

    def test_checkout_snapshot_unaffected_schedule_delete(self, api):
        client, db, clock, _ = api
        schedule(db, end_time="21:00")
        entry(db, created_at="2026-12-03T20:00:30+07:00",
              context={"schedule_id": "schedule-1", "token_type": "entry",
                       "start_time": "20:00", "end_time": "21:00",
                       "grade_name": "X RPL", "subject_name": "Math", "room_name": "Room A"})
        # Delete schedule
        with sqlite3.connect(db.db_path) as conn:
            conn.execute("DELETE FROM grade_schedules WHERE id = 'schedule-1'")
        clock[0] = datetime(2026, 12, 3, 20, 50, tzinfo=WIB)
        response = client.post("/attendance/checkout", json={"attendance_log_id": "entry-1"})
        # The immutable attendance snapshot survives schedule deletion.
        assert response.status_code == 200


class TestTimeFormats:
    """Support HH:MM and HH:MM:SS time formats."""

    def test_checkout_time_format_hhmm(self, api):
        client, db, clock, _ = api
        schedule(db, start_time="20:00", end_time="21:00")
        entry(db, context={"schedule_id": "schedule-1", "token_type": "entry",
                           "start_time": "20:00", "end_time": "21:00",
                           "grade_name": "X RPL", "subject_name": "Math", "room_name": "Room A"})
        response = client.post("/attendance/checkout", json={"attendance_log_id": "entry-1"})
        assert response.status_code == 200

    def test_checkout_time_format_hhmmss(self, api):
        client, db, clock, _ = api
        schedule(db, start_time="20:00:00", end_time="21:00:00")
        entry(db, context={"schedule_id": "schedule-1", "token_type": "entry",
                           "start_time": "20:00:00", "end_time": "21:00:00",
                           "grade_name": "X RPL", "subject_name": "Math", "room_name": "Room A"})
        response = client.post("/attendance/checkout", json={"attendance_log_id": "entry-1"})
        assert response.status_code == 200


class TestLegacyUTC:
    """Handle naive legacy UTC timestamps."""

    def test_checkout_naive_legacy_utc(self, api):
        client, db, clock, _ = api
        schedule(db)
        entry(db, created_at="2026-12-03T13:00:30Z")
        response = client.post("/attendance/checkout", json={"attendance_log_id": "entry-1"})
        assert response.status_code == 200


class TestInvalidData:
    """Future data and invalid dates should be handled safely."""

    def test_checkout_future_checkin_rejected(self, api):
        client, db, clock, _ = api
        schedule(db)
        entry(db, created_at="2026-12-04T20:00:30+07:00")
        clock[0] = datetime(2026, 12, 3, 20, 50, tzinfo=WIB)
        response = client.post("/attendance/checkout", json={"attendance_log_id": "entry-1"})
        assert response.status_code == 400


class TestTeachingSessions:
    """GET /attendance/teaching-sessions returns sessions with checkout status."""

    def test_teaching_sessions_includes_checkout_info(self, api):
        client, db, clock, _ = api
        schedule(db)
        entry(db, checkout_time="2026-12-03T20:50:00+07:00", minutes=49)
        response = client.get("/attendance/teaching-sessions")
        assert response.status_code == 200
        result = response.json()
        assert "server_time" in result
        assert "sessions" in result
        assert len(result["sessions"]) == 1
        session = result["sessions"][0]
        assert session["attendance_log_id"] == "entry-1"
        assert session["checkout_time"] is not None
        assert session["duration_minutes"] == 49
        assert session["can_checkout"] is False

    def test_teaching_sessions_open_session(self, api):
        client, db, clock, _ = api
        schedule(db)
        entry(db)
        response = client.get("/attendance/teaching-sessions")
        assert response.status_code == 200
        result = response.json()
        assert len(result["sessions"]) == 1
        session = result["sessions"][0]
        assert session["checkout_time"] is None
        assert session["can_checkout"] is True


def test_listing_full_iso_and_previous_month_pending(api):
    client, db, clock, _ = api
    entry(db, "old", created_at="2026-11-30T13:00:30")
    entry(db, "done", checkout_time=clock[0].isoformat(), minutes=49)
    entry(db, "other", teacher_id="teacher-2")
    result = client.get("/attendance/teaching-sessions").json()
    assert {s["attendance_log_id"] for s in result["sessions"]} == {"old", "done"}
    old = next(s for s in result["sessions"] if s["attendance_log_id"] == "old")
    assert old["checkin_time"] == "2026-11-30T20:00:30+07:00"
    assert old["room_name"] == "Room A"
    done = next(s for s in result["sessions"] if s["attendance_log_id"] == "done")
    assert done["checkout_time"] == clock[0].isoformat()
    assert done["teaching_duration_minutes"] == 49
    assert done["can_checkout"] is False


def test_today_wib_month_boundary_and_enrichment(api):
    client, db, clock, _ = api
    clock[0] = datetime(2026, 12, 1, 0, 10, tzinfo=WIB)
    entry(db, "today", created_at="2026-11-30T17:00:00Z")
    entry(db, "yesterday", created_at="2026-11-30T16:59:59Z")
    entry(db, "tomorrow", created_at="2026-12-01T17:00:00Z")
    result = client.get("/attendance/today").json()
    assert result["date"] == "2026-12-01"
    assert [row["id"] for row in result["logs"]] == ["today"]
    assert result["stats"]["total"] == 1
    assert result["logs"][0]["schedule_id"] == "schedule-1"
    assert result["logs"][0]["subject_name"] == "Math"


def test_reports_include_checkout_and_minutes(database):
    entry(database, checkout_time="2026-12-03T20:50:00+07:00", minutes=49)
    with sqlite3.connect(database.db_path) as conn:
        row = conn.execute("SELECT checkout_time, teaching_duration_minutes FROM attendance_logs WHERE id = 'entry-1'").fetchone()
    assert row == ("2026-12-03T20:50:00+07:00", 49)
    from src.attendance_history import build_history, build_sessions, summarize
    records = database.get_attendance_logs_by_period("2026-12-03", "2026-12-03", "teacher-1")
    assert summarize(records)["total_teaching_minutes"] == 49
    assert build_sessions(records)[0]["teaching_duration_minutes"] == 49
    assert build_sessions(records)[0]["checkout_time"] == row[0]
    history = build_history(records, "day", 2026, 12, 3)
    assert history["summary"]["total_teaching_minutes"] == 49
    assert history["history"][0]["total_teaching_minutes"] == 49
    assert history["history"][0]["teachers"][0]["total_teaching_minutes"] == 49


@pytest.mark.parametrize("context,status,created", [
    ({}, "on_time", "2026-12-03T13:00:00Z"),
    ("not-json", "on_time", "2026-12-03T13:00:00Z"),
    ([], "on_time", "2026-12-03T13:00:00Z"),
    ({"schedule_id": "s", "token_type": "exit", "start_time": "20:00", "end_time": "21:00"}, "on_time", "2026-12-03T13:00:00Z"),
    ({"schedule_id": "s", "token_type": "entry", "start_time": "20:00", "end_time": "bad"}, "on_time", "2026-12-03T13:00:00Z"),
    ({"schedule_id": "s", "token_type": "entry", "start_time": "20:00", "end_time": "21:00"}, "absent", "2026-12-03T13:00:00Z"),
    ({"schedule_id": "s", "token_type": "entry", "start_time": "20:00", "end_time": "21:00"}, "deferred", "2026-12-03T13:00:00Z"),
    ({"schedule_id": "s", "token_type": "entry", "start_time": "20:00", "end_time": "21:00"}, "late", "invalid-date"),
    ({"schedule_id": "s", "token_type": "entry", "start_time": "20:00", "end_time": "21:00"}, "late", "2026-12-03"),
    ({"schedule_id": "s", "token_type": "entry", "start_time": "20:00", "end_time": "21:00"}, "late", "2026-12-04T13:00:00Z"),
])
def test_invalid_entries_never_checkout_or_appear(api, context, status, created):
    client, db, _, _ = api
    entry(db, context=context, status=status, created_at=created)
    assert client.post("/attendance/checkout", json={"attendance_log_id": "entry-1"}).status_code == 400
    assert client.get("/attendance/teaching-sessions").json()["sessions"] == []
    assert db.get_attendance_log("entry-1")["checkout_time"] is None


def test_server_timestamp_captured_before_database_read(api, monkeypatch):
    client, db, clock, _ = api
    entry(db)
    original_time = clock[0].isoformat()
    original_read = db.get_attendance_log
    def slow_read(log_id):
        clock[0] += timedelta(minutes=5)
        return original_read(log_id)
    monkeypatch.setattr(db, "get_attendance_log", slow_read)
    receipt = client.post("/attendance/checkout", json={"attendance_log_id": "entry-1"}).json()
    assert receipt["checkout_time"] == original_time
    assert receipt["duration_minutes"] == 49
    clock[0] += timedelta(hours=1)
    retry = client.post("/attendance/checkout", json={"attendance_log_id": "entry-1"}).json()
    assert retry == receipt


def test_sqlite_atomic_checkout_cannot_overwrite_or_cross_owner(database):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    entry(database)
    barrier = Barrier(2)
    def submit(minutes):
        barrier.wait()
        return database.update_attendance_checkout("entry-1", "teacher-1", f"2026-12-03T20:{minutes}:00+07:00", minutes)
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(submit, [50, 51]))
    assert sorted(results) == [False, True]
    original = database.get_attendance_log("entry-1")
    assert not database.update_attendance_checkout("entry-1", "teacher-2", "2026-12-03T22:00:00+07:00", 120)
    assert not database.update_attendance_checkout("entry-1", "teacher-1", "2026-12-03T22:00:00+07:00", 120)
    assert database.get_attendance_log("entry-1") == original


def test_sqlite_schema_upgrade_is_repeatable(database):
    entry(database)
    database._init_db()
    database._init_db()
    assert database.get_attendance_log("entry-1")["checkout_time"] is None
    with sqlite3.connect(database.db_path) as conn:
        conn.execute("ALTER TABLE attendance_logs DROP COLUMN teaching_duration_minutes")
        conn.execute("DROP INDEX idx_attendance_checkout")
        conn.execute("ALTER TABLE attendance_logs DROP COLUMN checkout_time")
    database._init_db()
    assert database.get_attendance_log("entry-1")["teaching_duration_minutes"] is None


def test_second_precision_cutoff_and_naive_utc(api):
    client, db, clock, _ = api
    entry(db, created_at="2026-12-03 13:00:30", context={
        "schedule_id": "s", "token_type": "entry", "start_time": "20:00:00", "end_time": "21:00:30",
    })
    assert client.post("/attendance/checkout", json={"attendance_log_id": "entry-1"}).status_code == 400
    clock[0] += timedelta(seconds=30)
    receipt = client.post("/attendance/checkout", json={"attendance_log_id": "entry-1"}).json()
    assert receipt["checkin_time"] == "2026-12-03T20:00:30+07:00"
    assert receipt["checkout_time"] == clock[0].isoformat()
    assert receipt["teaching_duration_minutes"] == 50


def test_overnight_and_old_pending_checkout(api):
    """Overnight checkout dan old entry tanpa schedule context."""
    client, db, clock, _ = api
    # Overnight: masuk 23:00, selesai 00:30 (hari berikutnya)
    entry(db, "overnight", created_at="2026-12-02T23:00:00+07:00", context={
        "schedule_id": "s", "token_type": "entry", "start_time": "23:00", "end_time": "00:30",
        "grade_name": "X RPL", "subject_name": "Math", "room_name": "Room A"
    })
    clock[0] = datetime(2026, 12, 3, 0, 19, 59, tzinfo=WIB)
    # Checkout sebelum 10 menit sebelum end_time (00:20) ditolak
    assert client.post("/attendance/checkout", json={"attendance_log_id": "overnight"}).status_code == 400
    clock[0] += timedelta(seconds=1)
    receipt = client.post("/attendance/checkout", json={"attendance_log_id": "overnight"}).json()
    assert receipt["checkout_available_at"] == "2026-12-03T00:20:00+07:00"
    # Durasi = 00:20 (checkout time) - 23:00 (checkin) = 80 menit (capped at now, bukan end_time)
    assert receipt["duration_minutes"] == 80
    
    # Entry lama tanpa context schedule akan ditolak oleh teaching_session() validator
    # Test ini tidak lagi valid untuk behavior baru yang memerlukan schedule snapshot
    entry(db, "old-complete", created_at="2026-11-01T13:00:30", checkout_time="2026-11-01T14:00:00Z", minutes=59)
    ids = {s["attendance_log_id"] for s in client.get("/attendance/teaching-sessions").json()["sessions"]}
    assert ids == {"overnight"}


def test_checkout_missing_and_authentication(api):
    client, db, _, app = api
    assert client.post("/attendance/checkout", json={"attendance_log_id": "missing"}).status_code == 404
    assert client.post("/attendance/checkout", json={}).status_code == 422
    app.dependency_overrides.clear()
    assert client.get("/attendance/teaching-sessions").status_code in (401, 403)
    assert client.post("/attendance/checkout", json={"attendance_log_id": "missing"}).status_code in (401, 403)


class QueryRecorder:
    """Replace only the unavoidable external PostgREST transport."""
    def __init__(self, pages):
        import httpx
        self.params = httpx.QueryParams()
        self.pages = iter(pages)
        self.calls = []
    def __getattr__(self, name):
        def call(*args, **kwargs):
            self.calls.append((name, args, kwargs))
            if name == "execute":
                from types import SimpleNamespace
                return SimpleNamespace(data=next(self.pages), count=0)
            return self
        return call


def supabase_adapter(monkeypatch, pages):
    from src.supabase import SupabaseClient
    adapter = SupabaseClient.__new__(SupabaseClient)
    transport = QueryRecorder(pages)
    monkeypatch.setattr(adapter, "_get_client", lambda: transport)
    return adapter, transport


def test_supabase_atomic_owner_and_null_filter(monkeypatch):
    adapter, transport = supabase_adapter(monkeypatch, [[{"id": "entry-1"}], []])
    assert adapter.update_attendance_checkout("entry-1", "teacher-1", "2026-12-03T20:50:00+07:00", 49) is True
    assert adapter.update_attendance_checkout("entry-1", "teacher-1", "2026-12-03T21:00:00+07:00", 59) is False
    assert ("eq", ("teacher_id", "teacher-1"), {}) in transport.calls
    assert ("eq", ("id", "entry-1"), {}) in transport.calls
    assert ("is_", ("checkout_time", "null"), {}) in transport.calls
    payloads = [args[0] for name, args, _ in transport.calls if name == "update"]
    assert payloads[0] == {"checkout_time": "2026-12-03T20:50:00+07:00", "teaching_duration_minutes": 49}


def test_supabase_lists_all_pages_and_day_bounds(monkeypatch):
    adapter, transport = supabase_adapter(monkeypatch, [[{"id": str(i)} for i in range(500)], [{"id": "last"}]])
    assert len(adapter.get_teaching_session_logs("teacher-1", "2026-12-03")) == 501
    # Uses offset/limit params instead of range header
    assert ("limit", (500,), {}) in transport.calls
    assert ("offset", (0,), {}) in transport.calls
    assert ("offset", (500,), {}) in transport.calls
    filters = transport.params.get_list("or")
    assert len(filters) == 1
    assert filters[0].startswith("(checkout_time.is.null,and(")
    assert "created_at.gte.2026-12-03T00:00:00+07:00" in filters[0]
    assert "checkout_time.lt.2026-12-04T00:00:00+07:00" in filters[0]
    assert ("eq", ("teacher_id", "teacher-1"), {}) in transport.calls


def test_supabase_history_selects_receipts_and_period_reports(monkeypatch):
    adapter, transport = supabase_adapter(monkeypatch, [[]])
    adapter.get_attendance_by_teacher_and_month("teacher-1", 2026, 12)
    columns = next(args[0] for name, args, _ in transport.calls if name == "select")
    assert "checkout_time" in columns and "teaching_duration_minutes" in columns
    adapter, transport = supabase_adapter(monkeypatch, [[]])
    assert adapter.get_attendance_logs_by_period("2026-12-03", "2026-12-03", "teacher-1") == []
    assert ("select", ("*",), {}) in transport.calls
    assert ("gte", ("created_at", "2026-12-03T00:00:00+07:00"), {}) in transport.calls


def test_supabase_day_stats_use_wib_bounds(monkeypatch):
    adapter, transport = supabase_adapter(monkeypatch, [[], [], [], [], []])
    adapter.get_daily_attendance_stats("2026-12-03")
    assert ("gte", ("created_at", "2026-12-03T00:00:00+07:00"), {}) in transport.calls
    assert ("lt", ("created_at", "2026-12-04T00:00:00+07:00"), {}) in transport.calls
