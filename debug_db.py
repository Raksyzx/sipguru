#!/usr/bin/env python3
"""
Debug script: Check if get_teaching_session_logs returns attendance_context properly.
This will reveal if the issue is in DB query or enrichment.
"""
import sqlite3
import json
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).parent / "backend"))

from src.local_db import LocalDBClient
from src.attendance_history import enrich_record, WIB
from datetime import datetime, timezone, timedelta

WIB = timezone(timedelta(hours=7))

# Connect to production DB or create test
db_path = Path("/home/raksyz/sipguru/backend/instance/sipguru.sqlite")
if not db_path.exists():
    print(f"DB not found at {db_path}, creating test DB...")
    db = LocalDBClient()
    db_path = db.db_path
else:
    db = LocalDBClient()

print(f"Using DB: {db_path}")
print("=" * 80)

# Check if attendance_logs table has attendance_context column
conn = sqlite3.connect(db_path)
conn.row_factory = sqlite3.Row

# Get table schema
cursor = conn.execute("PRAGMA table_info(attendance_logs)")
columns = [row[1] for row in cursor.fetchall()]
print(f"Columns in attendance_logs: {columns}")
print()

# Check if attendance_context exists
if "attendance_context" not in columns:
    print("ERROR: attendance_context column NOT FOUND in attendance_logs!")
    print("This is the ROOT CAUSE - column needs to be added.")
    sys.exit(1)

# Get recent attendance logs
cursor = conn.execute("""
    SELECT id, teacher_id, status, created_at, attendance_context, checkout_time
    FROM attendance_logs
    ORDER BY created_at DESC
    LIMIT 10
""")
rows = cursor.fetchall()

print(f"Found {len(rows)} recent attendance logs:")
print("=" * 80)

for i, row in enumerate(rows, 1):
    row_dict = dict(row)
    print(f"\n{i}. Log ID: {row_dict['id']}")
    print(f"   Teacher: {row_dict['teacher_id']}")
    print(f"   Status: {row_dict['status']}")
    print(f"   Created: {row_dict['created_at']}")
    print(f"   Checkout: {row_dict['checkout_time']}")
    
    ctx_raw = row_dict.get('attendance_context')
    print(f"   attendance_context (raw): {type(ctx_raw).__name__} = {repr(ctx_raw[:100] if ctx_raw else None)}...")
    
    # Test enrich_record
    record = enrich_record(row_dict.copy())
    print(f"   After enrich_record:")
    print(f"     - schedule_id: {record.get('schedule_id')}")
    print(f"     - grade_name: {record.get('grade_name')}")
    print(f"     - subject_name: {record.get('subject_name')}")
    print(f"     - start_time: {record.get('start_time')}")
    print(f"     - end_time: {record.get('end_time')}")
    print(f"     - token_type: {record.get('token_type')}")
    
    # Check if enrich worked
    if not record.get('schedule_id'):
        print(f"   ⚠️  WARNING: schedule_id is MISSING after enrichment!")
    if not record.get('start_time') or not record.get('end_time'):
        print(f"   ⚠️  WARNING: start_time or end_time is MISSING after enrichment!")

print("\n" + "=" * 80)
print("Test complete")

conn.close()
