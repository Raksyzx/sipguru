#!/usr/bin/env python3
"""Direct test of teaching-sessions endpoint logic."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent / "backend"))

from src.local_db import LocalDBClient
from src.attendance_history import enrich_record, WIB
from src.teaching_sessions import teaching_session
from src.endpoints.attendance import get_teaching_sessions
from datetime import datetime, timezone, timedelta

WIB = timezone(timedelta(hours=7))

# Mock auth user
auth_user = {"user_id": "teacher-1", "email": "guru@test.com", "role": "teacher"}

# Mock database
import backend.src.database as db_module
test_db = LocalDBClient.__new__(LocalDBClient)
test_db.db_path = Path("/home/raksyz/sipguru/backend/instance/test_sipguru.sqlite")
db_module.get_db = lambda: test_db
db_module.db = test_db

print("=" * 80)
print("Direct test of get_teaching_sessions endpoint logic")
print("=" * 80)

# Call endpoint directly
import asyncio
result = asyncio.run(get_teaching_sessions(auth_user))

print("\nResponse:")
print(f"  server_time: {result.get('server_time')}")
print(f"  sessions count: {len(result.get('sessions', []))}")

for i, session in enumerate(result.get('sessions', []), 1):
    print(f"\n  Session {i}:")
    print(f"    attendance_log_id: {session['attendance_log_id']}")
    print(f"    grade_name: {session['grade_name']}")
    print(f"    subject_name: {session['subject_name']}")
    print(f"    room_name: {session['room_name']}")
    print(f"    start_time: {session['start_time']}")
    print(f"    end_time: {session['end_time']}")
    print(f"    can_checkout: {session['can_checkout']}")

print("\n" + "=" * 80)
