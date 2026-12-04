#!/usr/bin/env python3
"""
Test teaching-sessions endpoint logic with mock data.
This simulates what backend does and reveals where enrichment fails.
"""
import json
from datetime import datetime, timezone, timedelta
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent / "backend"))

from src.attendance_history import enrich_record, WIB
from src.teaching_sessions import teaching_session

WIB = timezone(timedelta(hours=7))

# Simulate a raw attendance log from Supabase (attendance_context as JSON string)
mock_log_from_supabase = {
    "id": "test-log-1",
    "teacher_id": "teacher-123",
    "room_id": "room-456",
    "status": "on_time",
    "created_at": "2026-12-04T08:15:00+07:00",
    "checkout_time": None,
    "attendance_context": json.dumps({  # Stored as JSON STRING in DB
        "schedule_id": "sched-789",
        "token_type": "entry",
        "lateness_minutes": 0,
        "start_time": "08:00",
        "end_time": "09:30",
        "grade_id": "grade-1",
        "grade_name": "X TM",
        "subject_id": "subj-1",
        "subject_name": "Mesin Turbo",
        "jurusan_id": "jurusan-1",
        "jurusan_name": "Teknik Mesin",
        "room_name": "RUMAH RAKA"
    }),
    "room_name": "RUMAH RAKA"  # From JOIN or separate fetch
}

print("=" * 80)
print("Testing enrichment and teaching_session with mock Supabase data")
print("=" * 80)

print("\n1. Raw log from Supabase:")
print(f"   attendance_context type: {type(mock_log_from_supabase['attendance_context']).__name__}")
print(f"   attendance_context preview: {mock_log_from_supabase['attendance_context'][:100]}...")

# Step 1: Enrich
print("\n2. After enrich_record():")
try:
    enriched = enrich_record(dict(mock_log_from_supabase))
    print(f"   schedule_id: {enriched.get('schedule_id')}")
    print(f"   grade_name: {enriched.get('grade_name')}")
    print(f"   subject_name: {enriched.get('subject_name')}")
    print(f"   start_time: {enriched.get('start_time')}")
    print(f"   end_time: {enriched.get('end_time')}")
    print(f"   token_type: {enriched.get('token_type')}")
except Exception as e:
    print(f"   ERROR: {e}")
    import traceback
    traceback.print_exc()
    enriched = None

# Step 2: teaching_session
if enriched:
    print("\n3. After teaching_session():")
    now = datetime(2026, 12, 4, 9, 0, tzinfo=WIB)  # 09:00 WIB
    try:
        session = teaching_session(enriched, now)
        print(f"   ✓ Session created successfully")
        print(f"   attendance_log_id: {session['attendance_log_id']}")
        print(f"   grade_name: {session['grade_name']}")
        print(f"   subject_name: {session['subject_name']}")
        print(f"   room_name: {session['room_name']}")
        print(f"   start_time: {session['start_time']}")
        print(f"   end_time: {session['end_time']}")
        print(f"   can_checkout: {session['can_checkout']}")
    except Exception as e:
        print(f"   ✗ ERROR: {e}")
        import traceback
        traceback.print_exc()

print("\n" + "=" * 80)
print("Test complete")
print("=" * 80)
