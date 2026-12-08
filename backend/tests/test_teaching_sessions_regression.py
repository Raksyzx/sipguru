"""Exercise the installed PostgREST builder; replace only HTTP transport."""
from datetime import datetime
import importlib

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from postgrest import SyncPostgrestClient

from src.attendance_history import WIB, period_bounds
from src.supabase import SupabaseClient


@pytest.fixture
def postgrest_adapter():
    requests = []
    pages = [[]]

    def respond(request):
        requests.append(request)
        start, end = period_bounds("2026-12-08", "2026-12-08")
        expected = (
            f"(checkout_time.is.null,and(created_at.gte.{start},created_at.lt.{end}),"
            f"and(checkout_time.gte.{start},checkout_time.lt.{end}))"
        )
        if request.url.params.get("or") != expected:
            return httpx.Response(400, json={
                "code": "PGRST100", "message": "Invalid OR expression",
                "details": None, "hint": None,
            })
        assert request.method == "GET"
        assert request.url.path == "/rest/v1/attendance_logs"
        assert request.url.params["teacher_id"] == "eq.teacher-1"
        assert request.url.params["status"] == "in.(on_time,late)"
        return httpx.Response(200, json=pages.pop(0))

    client = SyncPostgrestClient("https://database.example.invalid/rest/v1")
    client.session.close()
    client.session = httpx.Client(
        base_url="https://database.example.invalid/rest/v1/",
        transport=httpx.MockTransport(respond),
    )
    adapter = SupabaseClient.__new__(SupabaseClient)
    adapter.client = client
    try:
        yield adapter, requests, pages
    finally:
        client.session.close()


def test_installed_builder_serializes_session_query(postgrest_adapter):
    adapter, requests, _ = postgrest_adapter
    assert adapter.get_teaching_session_logs("teacher-1", "2026-12-08") == []
    assert len(requests) == 1
    assert requests[0].url.params.get_list("order") == ["created_at,id"]


def test_installed_builder_fetches_every_page(postgrest_adapter):
    adapter, requests, pages = postgrest_adapter
    pages[:] = [[{"id": str(i)} for i in range(500)], [{"id": "last"}]]
    logs = adapter.get_teaching_session_logs("teacher-1", "2026-12-08")
    assert len(logs) == 501
    assert logs[-1]["id"] == "last"
    # Uses offset/limit in params, Range header not used
    assert len(requests) == 2
    assert requests[0].url.params.get("offset") == "0"
    assert requests[0].url.params.get("limit") == "500"
    assert requests[1].url.params.get("offset") == "500"
    assert requests[1].url.params.get("limit") == "500"


def test_session_endpoint_works_with_installed_builder(postgrest_adapter, monkeypatch):
    adapter, requests, pages = postgrest_adapter
    pages[:] = [[{
        "id": "entry-1", "teacher_id": "teacher-1", "status": "on_time",
        "created_at": "2026-12-08T07:00:00+07:00", "checkout_time": None,
        "attendance_context": {
            "schedule_id": "sched-1", "token_type": "entry",
            "grade_name": "X RPL", "subject_name": "Matematika",
            "room_name": "Ruang 1", "start_time": "07:00", "end_time": "08:00",
        },
    }]]
    import src.database as database
    monkeypatch.setattr(database, "get_db", lambda: adapter)
    attendance = importlib.import_module("src.endpoints.attendance")
    monkeypatch.setattr(attendance, "db", adapter)

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            now = datetime(2026, 12, 8, 7, 30, tzinfo=WIB)
            return now.astimezone(tz) if tz else now.replace(tzinfo=None)

    monkeypatch.setattr(attendance, "datetime", Clock)
    app = FastAPI()
    app.include_router(attendance.router, prefix="/api/attendance")
    app.dependency_overrides[attendance.get_current_user] = lambda: {"user_id": "teacher-1"}
    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.get("/api/attendance/teaching-sessions")
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("application/json")
    session, = response.json()["sessions"]
    assert session["attendance_log_id"] == "entry-1"
    assert session["grade_name"] == "X RPL"
    assert session["subject_name"] == "Matematika"
    assert session["checkout_available_at"] == "2026-12-08T07:50:00+07:00"
    assert session["can_checkout"] is False
    assert len(requests) == 1
