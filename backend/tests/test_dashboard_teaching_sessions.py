"""Regression test: teaching sessions appear on dashboard after scan."""
from datetime import datetime, timezone
import importlib
from pathlib import Path
import secrets
import socket
import sqlite3
import tempfile

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from src.attendance_history import WIB
from src.local_db import LocalDBClient

SCRATCH = Path("/home/raksyz/.hermes/cache/scratch")


@pytest.fixture(autouse=True)
def forbid_network(monkeypatch):
    def denied(*args, **kwargs):
        raise AssertionError("Network access is forbidden in backend tests")
    monkeypatch.setattr(socket.socket, "connect", denied)
    monkeypatch.setattr(socket, "create_connection", denied)


@pytest.fixture
def api(monkeypatch):
    with tempfile.TemporaryDirectory(prefix="dashboard-sessions-", dir=SCRATCH) as directory:
        db = LocalDBClient.__new__(LocalDBClient)
        db.db_path = Path(directory) / "test.sqlite"
        db._init_db()
        clock = [datetime(2026, 12, 4, 7, 30, tzinfo=WIB)]
        connection = db._get_connection

        def frozen_connection():
            conn = connection()
            conn.create_function("current_timestamp", 0, lambda: clock[0].astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"))
            return conn

        monkeypatch.setattr(db, "_get_connection", frozen_connection)
        import src.database as db_module
        monkeypatch.setattr(db_module, "get_db", lambda: db)
        attendance = importlib.import_module("src.endpoints.attendance")
        monkeypatch.setattr(attendance, "db", db)
        monkeypatch.setattr(attendance.settings, "JWT_SECRET", secrets.token_urlsafe(32))
        monkeypatch.setattr("time.time", lambda: clock[0].timestamp())

        class Clock(datetime):
            @classmethod
            def now(cls, tz=None):
                utc = clock[0].astimezone(timezone.utc)
                return utc.astimezone(tz) if tz else utc.replace(tzinfo=None)

        monkeypatch.setattr(attendance, "datetime", Clock)
        with sqlite3.connect(db.db_path) as conn:
            conn.execute("INSERT INTO schools (id,name) VALUES ('school-1','Test school')")
            conn.execute("INSERT INTO users (id,email,nip,name,password,school_id) VALUES ('teacher-1','teacher@example.invalid','001','Test teacher',?,'school-1')", (secrets.token_hex(32),))
            conn.execute("INSERT INTO jurusan (id,school_id,name,code) VALUES ('major-1','school-1','RPL','RPL')")
            conn.execute("INSERT INTO grades (id,jurusan_id,school_id,name,grade_level) VALUES ('grade-1','major-1','school-1','X RPL',10)")
            conn.execute("INSERT INTO subjects (id,jurusan_id,school_id,name,code) VALUES ('subject-1','major-1','school-1','Matematika','MATH')")
            conn.execute("INSERT INTO rooms (id,school_id,name,room_code,geolocation) VALUES ('room-1','school-1','Ruang 1','R1','(-6.12,106.84)')")
            conn.execute("INSERT INTO grade_schedules (id,grade_id,subject_id,teacher_id,day_of_week,start_time,end_time,room_id) VALUES ('sched-1','grade-1','subject-1','teacher-1','Jumat','07:00','08:00','room-1')")
        app = FastAPI()
        app.include_router(attendance.router, prefix="/api/attendance")
        app.dependency_overrides[attendance.get_current_user] = lambda: {"user_id": "teacher-1", "role": "teacher"}
        with TestClient(app) as client:
            yield client, db, clock


def payload(db):
    from src.auth import generate_qr_lookup_id
    token = generate_qr_lookup_id("room-1", "sched-1", expiry_seconds=3600)
    db.create_qr_token("sched-1", "room-1", "grade-1", "subject-1", "teacher-1", token,
                       "2026-12-04T08:30:00+07:00", short_id=token.split(":")[1])
    return {"room_id": "room-1", "geolocation": {"latitude": -6.12, "longitude": 106.84, "accuracy": 10},
            "device_fingerprint": "test-device", "qr_token": token}


def test_teaching_sessions_endpoint_returns_session_after_submit(api):
    """Dashboard calls GET /api/attendance/teaching-sessions and expects the session to appear."""
    client, db, clock = api
    
    # Before scan: sessions should be empty
    before = client.get("/api/attendance/teaching-sessions")
    assert before.status_code == 200
    assert before.json()["sessions"] == []
    
    # Submit attendance
    submit = client.post("/api/attendance/submit", json=payload(db))
    assert submit.status_code == 200, submit.text
    log_id = submit.json()["log_id"]
    
    # After scan: session MUST appear in teaching-sessions
    after = client.get("/api/attendance/teaching-sessions")
    assert after.status_code == 200
    sessions = after.json()["sessions"]
    assert len(sessions) == 1, f"Expected 1 session after scan, got {len(sessions)}: {sessions}"
    assert sessions[0]["attendance_log_id"] == log_id
    assert sessions[0]["schedule_id"] == "sched-1"
    assert sessions[0]["grade_name"] == "X RPL"
    assert sessions[0]["subject_name"] == "Matematika"
    assert sessions[0]["checkin_time"] is not None
    assert sessions[0]["checkout_time"] is None
    assert sessions[0]["can_checkout"] is False


def test_teaching_sessions_shows_checkout_available_at(api):
    """Dashboard needs checkout_available_at to enable button at H-10."""
    client, db, clock = api
    
    # Set clock to just before 10-min window (07:50 for 08:00 end)
    clock[0] = datetime(2026, 12, 4, 7, 49, tzinfo=WIB)
    
    client.post("/api/attendance/submit", json=payload(db))
    
    # Before H-10: can_checkout should be False
    sessions = client.get("/api/attendance/teaching-sessions").json()["sessions"]
    assert sessions[0]["can_checkout"] is False
    assert sessions[0]["checkout_available_at"] == "2026-12-04T07:50:00+07:00"
    
    # At H-10: can_checkout should become True
    clock[0] = datetime(2026, 12, 4, 7, 50, tzinfo=WIB)
    sessions = client.get("/api/attendance/teaching-sessions").json()["sessions"]
    assert sessions[0]["can_checkout"] is True


def test_teaching_sessions_disappears_after_checkout(api):
    """After checkout, session should still appear but with completed status."""
    client, db, clock = api
    
    clock[0] = datetime(2026, 12, 4, 7, 50, tzinfo=WIB)  # H-10
    submit = client.post("/api/attendance/submit", json=payload(db))
    log_id = submit.json()["log_id"]
    
    # Checkout
    checkout = client.post("/api/attendance/checkout", json={"attendance_log_id": log_id})
    assert checkout.status_code == 200
    
    # Session still appears but with checkout_time
    sessions = client.get("/api/attendance/teaching-sessions").json()["sessions"]
    assert len(sessions) == 1
    assert sessions[0]["checkout_time"] is not None
    assert sessions[0]["duration_minutes"] is not None


if __name__ == '__main__':
    pytest.main([__file__, '-v'])
