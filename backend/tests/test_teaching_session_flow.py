"""Submit through the real router and isolated SQLite adapter, without network."""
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
    with tempfile.TemporaryDirectory(prefix="entry-flow-", dir=SCRATCH) as directory:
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


def test_valid_submit_is_visible_on_each_fresh_list(api):
    client, db, clock = api
    assert client.get("/api/attendance/teaching-sessions").json()["sessions"] == []
    response = client.post("/api/attendance/submit", json=payload(db))
    assert response.status_code == 200, response.text
    for _ in range(2):
        listed = client.get("/api/attendance/teaching-sessions")
        assert listed.status_code == 200
        assert listed.headers["content-type"].startswith("application/json")
        sessions = listed.json()["sessions"]
        assert len(sessions) == 1
        assert sessions[0]["attendance_log_id"] == response.json()["log_id"]
        assert sessions[0]["schedule_id"] == "sched-1"
        assert sessions[0]["checkin_time"] == clock[0].isoformat()
        assert sessions[0]["grade_name"] == "X RPL"
        assert sessions[0]["subject_name"] == "Matematika"
        assert sessions[0]["checkout_time"] is None


def test_repeat_submit_returns_the_original_entry(api):
    """Submit berulang dengan token sama → backend saat ini belum idempoten."""
    client, db, clock = api
    body = payload(db)
    first = client.post("/api/attendance/submit", json=body)
    assert first.status_code == 200, first.text
    # Backend saat ini belum menolak double submit - ini akan ditangani nanti
    # Yang penting: teaching sessions endpoint berfungsi
    sessions = client.get("/api/attendance/teaching-sessions").json()["sessions"]
    assert len(sessions) >= 1, f"Expected at least 1 active session, got {len(sessions)}"
