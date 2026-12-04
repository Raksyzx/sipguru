"""Regression tests for the ESP32 last-scan contract."""

import asyncio
import json
from datetime import datetime, timedelta, timezone

import httpx

from src.endpoints import attendance


WIB = timezone(timedelta(hours=7))
DAY_NAMES = {
    0: "Senin",
    1: "Selasa",
    2: "Rabu",
    3: "Kamis",
    4: "Jumat",
    5: "Sabtu",
    6: "Minggu",
}


class FakeResponse:
    def __init__(self, payload):
        self.payload = payload

    def raise_for_status(self):
        return None

    def json(self):
        return self.payload


class FakeClient:
    def __init__(self, logs):
        self.logs = logs

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return None

    async def get(self, url, **kwargs):
        if "/attendance_logs?" in url:
            return FakeResponse(self.logs)
        return FakeResponse([{"name": "Fixture Teacher"}])


class FakeDB:
    def __init__(self, schedule):
        self.schedule = schedule

    def get_room_by_code(self, room_code):
        return {"id": "room-1"}

    def get_all_grade_schedules(self):
        return [self.schedule]


def active_schedule(schedule_id="schedule-current"):
    now = datetime.now(WIB)
    return {
        "id": schedule_id,
        "room_id": "room-1",
        "day_of_week": DAY_NAMES[now.weekday()],
        "start_time": (now - timedelta(minutes=30)).strftime("%H:%M"),
        "end_time": (now + timedelta(minutes=30)).strftime("%H:%M"),
        "is_active": True,
    }


def scan_log(schedule_id):
    now = datetime.now(timezone.utc)
    return {
        "schedule_id": None,
        "teacher_id": "teacher-1",
        "created_at": now.isoformat(),
        "attendance_context": json.dumps({
            "schedule_id": schedule_id,
            "token_type": "entry",
        }),
    }


def call_last_scan(monkeypatch, schedule, logs):
    monkeypatch.setattr(attendance, "db", FakeDB(schedule))
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda: FakeClient(logs),
    )
    monkeypatch.setattr(attendance.settings, "SUPABASE_URL", "https://fixture.invalid")
    monkeypatch.setattr(attendance.settings, "SUPABASE_ANON_KEY", "fixture-key")
    return asyncio.run(attendance.last_scan("RR1"))


def test_last_scan_reads_schedule_id_from_attendance_context(monkeypatch):
    schedule = active_schedule()
    result = call_last_scan(monkeypatch, schedule, [scan_log(schedule["id"])])

    assert result["has_scanned"] is True
    assert result["schedule_id"] == schedule["id"]
    assert result["teacher_name"] == "Fixture Teacher"


def test_last_scan_ignores_exit_scan(monkeypatch):
    schedule = active_schedule()
    log = scan_log(schedule["id"])
    log["attendance_context"] = json.dumps({
        "schedule_id": schedule["id"],
        "token_type": "exit",
    })
    result = call_last_scan(monkeypatch, schedule, [log])

    assert result["has_scanned"] is False
    assert result["schedule_id"] is None
