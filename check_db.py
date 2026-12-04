#!/usr/bin/env python3
"""Check local DB for today's attendance logs and their context."""
import sqlite3
from pathlib import Path

db_path = Path("/home/raksyz/sipguru/backend/instance/sipguru.sqlite")
if not db_path.exists():
    print(f"DB not found at {db_path}")
    exit(1)

conn = sqlite3.connect(db_path)
conn.row_factory = sqlite3.Row

# Check total logs
cur = conn.execute("SELECT COUNT(*) as cnt FROM attendance_logs")
print("Total attendance_logs:", cur.fetchone()["cnt"])

# Check today's logs
cur = conn.execute("""
    SELECT id, teacher_id, status, created_at, checkout_time, 
           substr(attendance_context, 1, 150) as ctx_preview
    FROM attendance_logs
    WHERE date(created_at) = date('now')
    ORDER BY created_at DESC
    LIMIT 10
""")
rows = cur.fetchall()
print(f"\nToday's logs: {len(rows)}")
for r in rows:
    print(f"  - {r['id']}: teacher={r['teacher_id']}, status={r['status']}, checkout={r['checkout_time']}")
    print(f"    context preview: {r['ctx_preview']}...")

# Check grade_schedules
cur = conn.execute("SELECT COUNT(*) as cnt FROM grade_schedules")
print(f"\nTotal grade_schedules: {cur.fetchone()['cnt']}")

# Check schedules for today (Friday)
cur = conn.execute("""
    SELECT id, teacher_id, day_of_week, start_time, end_time, room_id
    FROM grade_schedules
    WHERE day_of_week = 'Jumat'
    LIMIT 5
""")
schedules = cur.fetchall()
print(f"\nJumat schedules: {len(schedules)}")
for s in schedules:
    print(f"  - {s['id']}: teacher={s['teacher_id']}, {s['start_time']}-{s['end_time']}, room={s['room_id']}")

conn.close()
