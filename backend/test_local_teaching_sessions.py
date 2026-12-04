#!/usr/bin/env python3
"""Test teaching-sessions endpoint with local test DB."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

from src.local_db import LocalDBClient
from src.attendance_history import enrich_record, WIB
from src.teaching_sessions import teaching_session
from datetime import datetime, timezone, timedelta

WIB = timezone(timedelta(hours=7))

# Connect to test DB
db = LocalDBClient.__new__(LocalDBClient)
db.db_path = Path("/home/raksyz/sipguru/backend/instance/test_sipguru.sqlite")

print("=" * 80)
print("Testing get_teaching_session_logs with local test DB")
print("=" * 80)

# Get today's date
today_str = datetime.now(WIB).date().isoformat()
print(f"\nToday: {today_str}")

# Fetch teaching session logs
logs = db.get_teaching_session_logs("teacher-1", today_str)
print(f"\nFound {len(logs)} teaching session logs for teacher-1")

for i, log in enumerate(logs, 1):
    print(f"\n--- Log {i} ---")
    print(f"ID: {log['id']}")
    print(f"Teacher: {log['teacher_id']}")
    print(f"Status: {log['status']}")
    print(f"Created: {log['created_at']}")
    print(f"Checkout: {log.get('checkout_time')}")
    
    ctx_raw = log.get('attendance_context')
    print(f"\nattendance_context (raw, first 150 chars):")
    print(f"  Type: {type(ctx_raw).__name__}")
    print(f"  Value: {ctx_raw[:150] if ctx_raw else 'NULL'}...")
    
    # Test enrich_record
    print(f"\nAfter enrich_record():")
    try:
        record = enrich_record(dict(log))
        print(f"  schedule_id: {record.get('schedule_id')}")
        print(f"  grade_name: {record.get('grade_name')}")
        print(f"  subject_name: {record.get('subject_name')}")
        print(f"  start_time: {record.get('start_time')}")
        print(f"  end_time: {record.get('end_time')}")
        print(f"  token_type: {record.get('token_type')}")
        
        # Test teaching_session
        print(f"\nAfter teaching_session():")
        now = datetime.now(WIB)
        session = teaching_session(record, now)
        print(f"  ✓ Session created successfully")
        print(f"  attendance_log_id: {session['attendance_log_id']}")
        print(f"  grade_name: {session['grade_name']}")
        print(f"  subject_name: {session['subject_name']}")
        print(f"  room_name: {session['room_name']}")
        print(f"  start_time: {session['start_time']}")
        print(f"  end_time: {session['end_time']}")
        print(f"  can_checkout: {session['can_checkout']}")
        
    except Exception as e:
        print(f"  ✗ ERROR: {e}")
        import traceback
        traceback.print_exc()

print("\n" + "=" * 80)
print("Test complete")
print("=" * 80)
