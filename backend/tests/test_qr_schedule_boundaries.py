"""Exercise the real device QR routes against isolated SQLite data."""
import datetime as datetime_module
import importlib
from datetime import datetime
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


@pytest.fixture
def device_api(monkeypatch):
    def denied(*args, **kwargs):
        raise AssertionError("Network access is forbidden in device QR tests")

    monkeypatch.setattr(socket.socket, "connect", denied)
    monkeypatch.setattr(socket, "create_connection", denied)
    with tempfile.TemporaryDirectory(prefix="qr-boundaries-", dir=SCRATCH) as directory:
        db = LocalDBClient.__new__(LocalDBClient)
        db.db_path = Path(directory) / "test.sqlite"
        db._init_db()
        clock = [datetime(2026, 12, 7, 7, 0, tzinfo=WIB)]

        class Clock(datetime):
            @classmethod
            def now(cls, tz=None):
                value = clock[0].astimezone(datetime_module.timezone.utc)
                return value.astimezone(tz) if tz else value.replace(tzinfo=None)

        monkeypatch.setattr(datetime_module, "datetime", Clock)
        monkeypatch.setattr("time.time", lambda: clock[0].timestamp())
        import src.database as database
        monkeypatch.setattr(database, "get_db", lambda: db)
        qr = importlib.import_module("src.endpoints.qr")
        monkeypatch.setattr(qr, "db", db)
        monkeypatch.setattr(qr.settings, "JWT_SECRET", secrets.token_urlsafe(32))
        with sqlite3.connect(db.db_path) as conn:
            conn.execute("INSERT INTO schools (id,name) VALUES ('school-1','Test school')")
            conn.execute("INSERT INTO users (id,email,nip,name,password,school_id) VALUES ('teacher-1','teacher@example.invalid','001','Test teacher',?,'school-1')", (secrets.token_hex(32),))
            conn.execute("INSERT INTO jurusan (id,school_id,name,code) VALUES ('major-1','school-1','RPL','RPL')")
            conn.execute("INSERT INTO grades (id,jurusan_id,school_id,name,grade_level) VALUES ('grade-1','major-1','school-1','X RPL',10)")
            conn.execute("INSERT INTO subjects (id,jurusan_id,school_id,name,code) VALUES ('subject-1','major-1','school-1','Matematika','MATH')")
            conn.execute("INSERT INTO rooms (id,school_id,name,room_code) VALUES ('room-1','school-1','Ruang 1','R1')")
            conn.execute("INSERT INTO grade_schedules (id,grade_id,subject_id,teacher_id,day_of_week,start_time,end_time,room_id) VALUES ('sched-1','grade-1','subject-1','teacher-1','Senin','06:22','07:00','room-1')")
        app = FastAPI()
        app.include_router(qr.router, prefix="/api/qr")
        with TestClient(app) as client:
            yield client, db, clock


@pytest.mark.parametrize("when", ["07:00:00", "07:06:07", "07:10:00", "07:10:01"])
def test_room_does_not_keep_ended_schedule_active(device_api, when):
    client, db, clock = device_api
    clock[0] = datetime.fromisoformat(f"2026-12-07T{when}+07:00")
    response = client.get("/api/qr/room-state/R1")
    assert response.status_code == 200, response.text
    assert response.json()["state"] == "IDLE"
    assert response.json()["current_schedule"] is None


@pytest.mark.parametrize("route", ["esp32", "auto"])
@pytest.mark.parametrize("token_type", ["entry", "exit"])
def test_device_routes_reject_tokens_at_schedule_end(device_api, route, token_type):
    client, db, clock = device_api
    if route == "esp32":
        response = client.post("/api/qr/esp32/token", json={
            "schedule_id": "sched-1", "room_code": "R1", "token_type": token_type,
        })
    else:
        response = client.post(f"/api/qr/auto-token/sched-1?token_type={token_type}")
    assert response.status_code == 400, response.text
    assert db.get_qr_tokens_by_schedule("sched-1") == []


@pytest.mark.parametrize("route", ["esp32", "auto"])
def test_device_token_expiry_does_not_outlive_schedule(device_api, route):
    client, db, clock = device_api
    clock[0] = datetime(2026, 12, 7, 6, 59, 55, tzinfo=WIB)
    if route == "esp32":
        response = client.post("/api/qr/esp32/token", json={
            "schedule_id": "sched-1", "room_code": "R1", "token_type": "entry",
        })
    else:
        response = client.post("/api/qr/auto-token/sched-1?token_type=entry")
    assert response.status_code == 200, response.text
    expiry = datetime.fromisoformat(response.json()["expires_at"])
    assert expiry == datetime(2026, 12, 7, 7, 0, tzinfo=WIB)
    if route == "auto":
        assert response.json()["expires_in"] == 5


@pytest.mark.parametrize("route", ["esp32", "auto"])
def test_device_routes_reject_other_weekday_schedule(device_api, route):
    client, db, clock = device_api
    clock[0] = datetime(2026, 12, 8, 6, 30, tzinfo=WIB)
    if route == "esp32":
        response = client.post("/api/qr/esp32/token", json={
            "schedule_id": "sched-1", "room_code": "R1", "token_type": "entry",
        })
    else:
        response = client.post("/api/qr/auto-token/sched-1?token_type=entry")
    assert response.status_code == 400, response.text
    assert db.get_qr_tokens_by_schedule("sched-1") == []


def test_yesterdays_exit_scan_does_not_end_todays_class(device_api):
    client, db, clock = device_api
    clock[0] = datetime(2026, 12, 7, 6, 30, tzinfo=WIB)
    token = secrets.token_urlsafe(16)
    db.create_qr_token("sched-1", "room-1", "grade-1", "subject-1", "teacher-1", token,
                       "2026-11-30T00:10:00+00:00", token_type="exit")
    db.update_qr_token_state(token, "exit_scanned", "2026-11-30T00:00:00+00:00")
    response = client.get("/api/qr/room-state/R1")
    assert response.status_code == 200, response.text
    assert response.json()["state"] == "CLASS_ACTIVE"
    assert response.json()["current_schedule"]["id"] == "sched-1"
