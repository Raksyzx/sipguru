"""Offline report downloads read back from the bytes returned by the real routers."""

import csv
from datetime import datetime, timedelta, timezone
import importlib
import io
import json
from pathlib import Path
import socket
import sqlite3
import tempfile
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from src.local_db import LocalDBClient

WIB = timezone(timedelta(hours=7))
SCRATCH = Path("/home/raksyz/.hermes/cache/scratch")
PERIOD = {"filter_type": "day", "year": 2026, "month": 12, "day": 3}
ORIGINAL_HEADERS = [
    "Tanggal", "Waktu (WIB)", "NIP", "Nama Guru", "Jurusan", "Kelas",
    "Mata Pelajaran", "Ruangan", "Status", "Keterlambatan (menit)",
]
EXPORT_HEADERS = ORIGINAL_HEADERS + ["Waktu Checkout (WIB)", "Durasi Mengajar (menit)"]


@pytest.fixture(autouse=True)
def forbid_network(monkeypatch):
    def denied(*args, **kwargs):
        raise AssertionError("Network access is forbidden in report tests")

    monkeypatch.setattr(socket.socket, "connect", denied)
    monkeypatch.setattr(socket, "create_connection", denied)


@pytest.fixture
def api(monkeypatch):
    with tempfile.TemporaryDirectory(prefix="report-exports-", dir=SCRATCH) as directory:
        database = LocalDBClient.__new__(LocalDBClient)
        database.db_path = Path(directory) / "test.sqlite"
        database._init_db()
        import src.database as db_module

        monkeypatch.setattr(db_module, "get_db", lambda: database)
        reports = importlib.import_module("src.endpoints.reports")
        attendance = importlib.import_module("src.endpoints.attendance")
        monkeypatch.setattr(reports, "db", database)
        monkeypatch.setattr(attendance, "db", database)
        clock = [datetime(2026, 12, 3, 22, 15, 17, tzinfo=WIB)]

        class Clock(datetime):
            @classmethod
            def now(cls, tz=None):
                return clock[0].astimezone(tz) if tz else clock[0].replace(tzinfo=None)

        monkeypatch.setattr(reports, "datetime", Clock)
        monkeypatch.setattr(attendance, "datetime", Clock)
        app = FastAPI()
        app.include_router(reports.router, prefix="/api/reports")
        app.include_router(attendance.router, prefix="/api/attendance")
        app.dependency_overrides[reports.get_current_user] = lambda: {
            "user_id": "teacher-1", "role": "teacher",
        }
        assert reports.db.db_path == attendance.db.db_path == database.db_path
        with TestClient(app) as client:
            yield SimpleNamespace(client=client, db=database, clock=clock, app=app)


def entry(api, log_id="entry-1", *, created_at="2026-12-03T13:00:30Z",
          checkout_time=None, minutes=None, teacher_id="teacher-1", context=None):
    snapshot = {
        "schedule_id": "schedule-1", "token_type": "entry",
        "start_time": "20:00", "end_time": "21:00",
        "jurusan_id": "jurusan-1", "jurusan_name": "Rekayasa Perangkat Lunak",
        "grade_id": "grade-1", "grade_name": "X RPL",
        "subject_id": "subject-1", "subject_name": "Matematika",
        "room_name": "Lab Snapshot",
    }
    snapshot.update(context or {})
    with sqlite3.connect(api.db.db_path) as connection:
        connection.execute("""
            INSERT OR IGNORE INTO users (id, email, nip, name, password)
            VALUES (?, ?, ?, 'Guru Laporan', 'unused-test-value')
        """, (teacher_id, f"{teacher_id}@example.invalid", f"001-{teacher_id}"))
        connection.execute("""
            INSERT INTO attendance_logs
                (id, teacher_id, room_id, status, created_at, attendance_context,
                 checkout_time, teaching_duration_minutes)
            VALUES (?, ?, 'room-1', 'on_time', ?, ?, ?, ?)
        """, (log_id, teacher_id, created_at, json.dumps(snapshot), checkout_time, minutes))
    return log_id


def download(api, kind, **filters):
    response = api.client.get(f"/api/reports/attendance/{kind}", params=PERIOD | filters)
    assert response.status_code == 200, response.text
    return response


def csv_rows(response):
    return list(csv.reader(io.StringIO(response.content.decode("utf-8-sig"))))


def test_csv_exports_authoritative_scan_and_saved_capped_checkout(api):
    log_id = entry(api, created_at="2026-12-03T20:00:30+07:00")
    # clock[0] = 22:15:17, checkin = 20:00:30 -> durasi = 134 menit (2 jam 14 menit)
    receipt = api.client.post("/api/attendance/checkout", json={"attendance_log_id": log_id})
    assert receipt.status_code == 200, receipt.text
    assert receipt.json()["checkout_time"] == "2026-12-03T21:00:00+07:00"
    assert receipt.json()["duration_minutes"] == 134  # 22:15 - 20:00 = 134 menit
    # Verifikasi checkout_clicked_at tersimpan
    with sqlite3.connect(api.db.db_path) as conn:
        row = conn.execute("SELECT checkout_clicked_at FROM attendance_logs WHERE id = ?", (log_id,)).fetchone()
    assert row[0] == "2026-12-03T22:15:17+07:00"  # Waktu klik = clock[0] saat checkout
    api.clock[0] += timedelta(days=2)

    response = download(api, "csv")
    assert response.headers["content-type"] == "text/csv; charset=utf-8"
    assert response.content.startswith(b"\xef\xbb\xbf")
    assert response.headers["content-disposition"].endswith(
        'history_absensi_2026-12-03_to_2026-12-03.csv"'
    )
    rows = csv_rows(response)
    assert rows[0] == EXPORT_HEADERS
    assert rows[1] == [
        "2026-12-03", "20:00:30", "001-teacher-1", "Guru Laporan",
        "Rekayasa Perangkat Lunak", "X RPL", "Matematika", "Lab Snapshot",
        "on_time", "0", "2026-12-03 21:00:00", "134",
    ]
    assert len(rows) == 2


def test_excel_roundtrip_keeps_saved_values_and_teaching_total(api):
    from openpyxl import load_workbook

    entry(api, checkout_time="2026-12-03T14:00:17Z", minutes=59)
    response = download(api, "excel")
    assert response.headers["content-type"] == (
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    )
    workbook = load_workbook(io.BytesIO(response.content))
    sheet = workbook["History Absensi"]
    rows = list(sheet.values)
    assert rows[0] == tuple(EXPORT_HEADERS)
    assert rows[1] == (
        "2026-12-03", "20:00:30", "001-teacher-1", "Guru Laporan",
        "Rekayasa Perangkat Lunak", "X RPL", "Matematika", "Lab Snapshot",
        "on_time", 0, "2026-12-03 21:00:17", 59,
    )
    assert sheet["L2"].data_type == "n"
    assert sheet.column_dimensions["K"].width >= 22
    assert sheet.column_dimensions["L"].width >= 22
    assert sheet.freeze_panes == "A2"
    assert sheet.auto_filter.ref == "A1:L2"
    summary = dict(workbook["Ringkasan"].values)
    assert summary["Total Durasi Mengajar (menit)"] == 59
    workbook.close()
