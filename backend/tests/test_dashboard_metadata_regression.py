"""Regression test: Jadwal Berjalan muncul setelah presensi dengan metadata lengkap."""
from datetime import datetime, timezone, timedelta
import json
import os
import sys

# Ensure src is importable
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from src.local_db import LocalDBClient
from src.teaching_sessions import teaching_session
from src.attendance_history import WIB

WIB = timezone(timedelta(hours=7))

def test_teaching_session_has_metadata_after_scan():
    """Presensi entry → teaching session endpoint mengembalikan grade_name, subject_name, room_name."""
    isolated_path = "/tmp/sipguru_test_dashboard_" + datetime.now().strftime("%Y%m%d_%H%M%S_%f") + ".db"
    
    db = LocalDBClient.__new__(LocalDBClient)
    db.db_path = isolated_path
    db._init_db()
    
    # Seed data
    teacher_id = "teacher-test-001"
    room_id = "room-rr1"
    grade_id = "grade-xii-rpl-1"
    subject_id = "subject-pkl"
    jurusan_id = "jurusan-rpl"
    schedule_id = "sched-001"
    
    db.create_user(teacher_id, "Guru Uji", "guru@test.com", "123456", "NIP001", "GURU")
    db.create_room(room_id, "RR1", "Ruang RR1", geofence_radius=50)
    db.create_jurusan(jurusan_id, "RPL", "Rekayasa Perangkat Lunak")
    db.create_grade(grade_id, "XII RPL 1", jurusan_id, 12)
    db.create_subject(name="PKL", code="rpl", description="Praktek Kerja Lapangan", school_id="school-default", jurusan_id=jurusan_id)
    db.create_grade_schedule(grade_id=grade_id, subject_id=subject_id, teacher_id=teacher_id, day_of_week="Senin", start_time="07:00", end_time="09:00", room_id=room_id)
    
    # Simulate presensi entry
    now = datetime.now(WIB)
    context = {
        "schedule_id": schedule_id,
        "room_name": "Ruang RR1",
        "grade_name": "XII RPL 1",
        "subject_name": "PKL",
        "jurusan_name": "RPL",
        "token_type": "entry",
        "start_time": "07:00",
        "end_time": "09:00",
    }
    
    log_id = db.create_attendance_log(
        teacher_id=teacher_id,
        room_id=room_id,
        status="on_time",
        attendance_context=context,
    )
    
    # Fetch teaching sessions
    logs = db.get_teaching_session_logs(teacher_id, now.date().isoformat())
    
    assert len(logs) == 1, f"Expected 1 log, got {len(logs)}"
    
    log = logs[0]
    session = teaching_session(log, now)
    
    # Assert metadata populated
    assert session["grade_name"] == "XII RPL 1", f"grade_name empty: {session['grade_name']}"
    assert session["subject_name"] == "PKL", f"subject_name empty: {session['subject_name']}"
    assert session["room_name"] == "Ruang RR1", f"room_name empty: {session['room_name']}"
    assert session["schedule_id"] == schedule_id, f"schedule_id mismatch: {session['schedule_id']}"
    
    print("✓ Test passed: teaching session has full metadata")
    
    # Cleanup
    os.remove(isolated_path)

if __name__ == "__main__":
    test_teaching_session_has_metadata_after_scan()
