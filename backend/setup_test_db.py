#!/usr/bin/env python3
"""
Setup local test database with realistic data for testing teaching-sessions endpoint.
Creates DB with schema, seeds teacher, schedules, and attendance logs for today.
"""
import sqlite3
import json
from pathlib import Path
from datetime import datetime, timezone, timedelta
import hashlib

# Use same schema as local_db.py
DB_PATH = Path("/home/raksyz/sipguru/backend/instance/test_sipguru.sqlite")
DB_PATH.parent.mkdir(parents=True, exist_ok=True)

# Remove existing DB
if DB_PATH.exists():
    DB_PATH.unlink()
    print(f"Removed existing DB: {DB_PATH}")

conn = sqlite3.connect(DB_PATH)
conn.row_factory = sqlite3.Row
cursor = conn.cursor()

WIB = timezone(timedelta(hours=7))

print("Creating schema...")

# Create tables (matching local_db.py schema)
cursor.executescript("""
-- Schools
CREATE TABLE schools (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    address TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

-- Users
CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    nip TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    role TEXT DEFAULT 'teacher',
    phone TEXT,
    school_id TEXT,
    password TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

-- Jurusan
CREATE TABLE jurusan (
    id TEXT PRIMARY KEY,
    school_id TEXT NOT NULL,
    name TEXT NOT NULL,
    code TEXT UNIQUE NOT NULL,
    description TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (school_id) REFERENCES schools(id)
);

-- Subjects
CREATE TABLE subjects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    code TEXT UNIQUE NOT NULL,
    description TEXT,
    jurusan_id TEXT NOT NULL,
    school_id TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (jurusan_id) REFERENCES jurusan(id),
    FOREIGN KEY (school_id) REFERENCES schools(id)
);

-- Grades
CREATE TABLE grades (
    id TEXT PRIMARY KEY,
    jurusan_id TEXT NOT NULL,
    school_id TEXT NOT NULL,
    name TEXT NOT NULL,
    grade_level INTEGER NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (jurusan_id) REFERENCES jurusan(id),
    FOREIGN KEY (school_id) REFERENCES schools(id)
);

-- Rooms
CREATE TABLE rooms (
    id TEXT PRIMARY KEY,
    school_id TEXT NOT NULL,
    name TEXT NOT NULL,
    room_code TEXT UNIQUE NOT NULL,
    geofence_radius INTEGER DEFAULT 150,
    geolocation TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (school_id) REFERENCES schools(id)
);

-- Grade Schedules
CREATE TABLE grade_schedules (
    id TEXT PRIMARY KEY,
    grade_id TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    teacher_id TEXT NOT NULL,
    day_of_week TEXT NOT NULL,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    room_id TEXT,
    is_active INTEGER DEFAULT 1,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (grade_id) REFERENCES grades(id),
    FOREIGN KEY (subject_id) REFERENCES subjects(id),
    FOREIGN KEY (teacher_id) REFERENCES users(id),
    FOREIGN KEY (room_id) REFERENCES rooms(id)
);

-- Attendance Logs
CREATE TABLE attendance_logs (
    id TEXT PRIMARY KEY,
    teacher_id TEXT NOT NULL,
    room_id TEXT NOT NULL,
    status TEXT NOT NULL,
    geolocation TEXT,
    qr_token TEXT,
    device_fingerprint TEXT,
    lateness_minutes INTEGER,
    admin_remarks TEXT,
    attendance_context TEXT,
    checkout_time TEXT,
    teaching_duration_minutes INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (teacher_id) REFERENCES users(id),
    FOREIGN KEY (room_id) REFERENCES rooms(id)
);

-- QR Tokens
CREATE TABLE qr_tokens (
    id TEXT PRIMARY KEY,
    schedule_id TEXT NOT NULL,
    room_id TEXT NOT NULL,
    grade_id TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    teacher_id TEXT NOT NULL,
    token TEXT UNIQUE NOT NULL,
    short_id TEXT,
    expires_at TEXT NOT NULL,
    is_active INTEGER DEFAULT 1,
    is_used INTEGER DEFAULT 0,
    used_at TEXT,
    scanned_at TEXT,
    token_type TEXT DEFAULT 'entry',
    state TEXT DEFAULT 'scheduled',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

-- Device Bindings
CREATE TABLE device_bindings (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    device_fingerprint TEXT NOT NULL,
    device_name TEXT,
    last_used TEXT DEFAULT CURRENT_TIMESTAMP,
    is_active INTEGER DEFAULT 1,
    unbind_code_hash TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, device_fingerprint),
    FOREIGN KEY (user_id) REFERENCES users(id)
);

-- Leave Requests
CREATE TABLE leave_requests (
    id TEXT PRIMARY KEY,
    teacher_id TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    reason TEXT NOT NULL,
    status TEXT DEFAULT 'pending',
    approved_by TEXT,
    approved_at TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (teacher_id) REFERENCES users(id),
    FOREIGN KEY (approved_by) REFERENCES users(id)
);
""")

print("Seeding data...")

# Get today's info
now = datetime.now(WIB)
today = now.date()
today_str = today.isoformat()
day_name_map = {
    "Monday": "Senin", "Tuesday": "Selasa", "Wednesday": "Rabu",
    "Thursday": "Kamis", "Friday": "Jumat", "Saturday": "Sabtu", "Sunday": "Minggu"
}
today_day_name = day_name_map[now.strftime("%A")]

print(f"Today: {today_str} ({today_day_name})")

# Seed data
password_hash = hashlib.sha256("password123".encode()).hexdigest()

# School
cursor.execute("INSERT INTO schools (id, name) VALUES ('school-1', 'SMK Test')")

# Teacher
cursor.execute("""
    INSERT INTO users (id, email, name, nip, role, password, school_id)
    VALUES ('teacher-1', 'guru@test.com', 'Test Guru', 'NIP001', 'teacher', ?, 'school-1')
""", (password_hash,))

# Jurusan
cursor.execute("""
    INSERT INTO jurusan (id, school_id, name, code)
    VALUES ('jurusan-1', 'school-1', 'Teknik Mesin', 'TM')
""")

# Subject
cursor.execute("""
    INSERT INTO subjects (id, jurusan_id, school_id, name, code)
    VALUES ('subject-1', 'jurusan-1', 'school-1', 'Mesin Turbo', 'MT001')
""")

# Grade
cursor.execute("""
    INSERT INTO grades (id, jurusan_id, school_id, name, grade_level)
    VALUES ('grade-1', 'jurusan-1', 'school-1', 'X TM', 10)
""")

# Room
cursor.execute("""
    INSERT INTO rooms (id, school_id, name, room_code)
    VALUES ('room-1', 'school-1', 'RUMAH RAKA', 'RR1')
""")

# Schedule for TODAY
schedule_start = "08:00"
schedule_end = "09:30"
cursor.execute("""
    INSERT INTO grade_schedules 
    (id, grade_id, subject_id, teacher_id, day_of_week, start_time, end_time, room_id)
    VALUES ('schedule-1', 'grade-1', 'subject-1', 'teacher-1', ?, ?, ?, 'room-1')
""", (today_day_name, schedule_start, schedule_end))

print(f"Created schedule: {today_day_name} {schedule_start}-{schedule_end}")

# Attendance context (as JSON string, same as production)
attendance_context = {
    "schedule_id": "schedule-1",
    "token_type": "entry",
    "lateness_minutes": 0,
    "start_time": schedule_start,
    "end_time": schedule_end,
    "grade_id": "grade-1",
    "grade_name": "X TM",
    "subject_id": "subject-1",
    "subject_name": "Mesin Turbo",
    "jurusan_id": "jurusan-1",
    "jurusan_name": "Teknik Mesin",
    "room_name": "RUMAH RAKA"
}

# Attendance log for TODAY (check-in at 08:15)
checkin_time = now.replace(hour=8, minute=15, second=0).isoformat()
cursor.execute("""
    INSERT INTO attendance_logs 
    (id, teacher_id, room_id, status, attendance_context, created_at)
    VALUES ('log-1', 'teacher-1', 'room-1', 'on_time', ?, ?)
""", (json.dumps(attendance_context), checkin_time))

print(f"Created attendance log: {checkin_time}")

conn.commit()

# Verify
print("\n" + "=" * 80)
print("Database created successfully!")
print("=" * 80)

cursor.execute("SELECT COUNT(*) FROM attendance_logs")
print(f"Total attendance_logs: {cursor.fetchone()[0]}")

cursor.execute("""
    SELECT id, teacher_id, status, created_at, attendance_context
    FROM attendance_logs
    WHERE date(created_at) = date('now')
""")
today_logs = cursor.fetchall()
print(f"Today's attendance_logs: {len(today_logs)}")
for log in today_logs:
    ctx = json.loads(log[3]) if log[3] else None
    print(f"  - {log[0]}: teacher={log[1]}, status={log[2]}, schedule_id={ctx.get('schedule_id') if ctx else 'N/A'}")

cursor.execute("""
    SELECT id, day_of_week, start_time, end_time
    FROM grade_schedules
    WHERE day_of_week = ?
""", (today_day_name,))
schedules = cursor.fetchall()
print(f"\n{today_day_name} schedules: {len(schedules)}")
for s in schedules:
    print(f"  - {s[0]}: {s[1]} {s[2]}-{s[3]}")

conn.close()

print(f"\nDB path: {DB_PATH}")
print(f"\nTo test: DEVELOPMENT=1 python -m uvicorn src.main:app --host 0.0.0.0 --port 8000")
