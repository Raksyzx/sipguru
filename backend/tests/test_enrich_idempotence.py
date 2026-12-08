"""Regression test: enrich_record idempotence for flattened vs JSON-string context."""
import pytest
from src.attendance_history import enrich_record


def test_enrich_idempotent_json_string():
    """Enriching a record with JSON-string attendance_context twice yields same result."""
    import json
    context = {
        "schedule_id": "sched-1", "grade_name": "X RPL", "subject_name": "Matematika",
        "room_name": "Ruang A", "start_time": "07:00", "end_time": "08:00",
        "token_type": "entry", "lateness_minutes": 0
    }
    record = {
        "id": "log-1", "teacher_id": "t1", "room_id": "r1", "status": "on_time",
        "attendance_context": json.dumps(context), "created_at": "2026-12-08T07:00:00+07:00"
    }
    first = enrich_record(record.copy())
    second = enrich_record(first.copy())
    for key in ("schedule_id", "grade_name", "subject_name", "room_name", "start_time", "end_time", "token_type"):
        assert first.get(key) == second.get(key), f"Field {key} changed on second enrich"


def test_enrich_idempotent_flattened():
    """Enriching an already-flattened record preserves all snapshot fields."""
    flattened = {
        "id": "log-1", "teacher_id": "t1", "room_id": "r1", "status": "on_time",
        "schedule_id": "sched-1", "grade_name": "X RPL", "subject_name": "Matematika",
        "room_name": "Ruang A", "start_time": "07:00", "end_time": "08:00",
        "token_type": "entry", "lateness_minutes": 0, "created_at": "2026-12-08T07:00:00+07:00"
    }
    result = enrich_record(flattened.copy())
    assert result["schedule_id"] == "sched-1"
    assert result["grade_name"] == "X RPL"
    assert result["subject_name"] == "Matematika"
    assert result["start_time"] == "07:00"
    assert result["end_time"] == "08:00"


def test_enrich_handles_missing_context():
    """Record without attendance_context enriches to empty snapshots safely."""
    record = {"id": "log-1", "teacher_id": "t1", "room_id": "r1", "status": "on_time", "created_at": "2026-12-08T07:00:00+07:00"}
    result = enrich_record(record)
    assert result.get("schedule_id") is None
    assert result.get("grade_name") is None
    assert result.get("subject_name") is None


def test_snapshot_takes_priority_over_joined_fields():
    context = {
        "schedule_id": "original-schedule", "token_type": "entry",
        "grade_name": "Original class", "subject_name": "Original subject",
        "room_name": "Original room", "start_time": "07:00", "end_time": "08:00",
    }
    record = {"attendance_context": context, **{
        field: "edited-live-value" for field in context
    }}
    result = enrich_record(record)
    for field, value in context.items():
        assert result[field] == value
    assert enrich_record(result.copy()) == result


if __name__ == '__main__':
    pytest.main([__file__, '-v'])
