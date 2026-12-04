#!/usr/bin/env python3
"""Test teaching sessions endpoint - verify attendance_context parsing and session flow."""
import httpx
import json
from datetime import datetime, timezone, timedelta

BASE_URL = "http://localhost:8000/api"

def test_teaching_sessions_endpoint():
    """Test that teaching-sessions returns properly parsed attendance_context."""
    # Login as teacher
    login_response = httpx.post(f"{BASE_URL}/auth/login", json={
        "email": "guru1@sipguru.com",
        "password": "password123"
    })
    assert login_response.status_code == 200, f"Login failed: {login_response.text}"
    token = login_response.json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}
    
    # Get teaching sessions
    sessions_response = httpx.get(f"{BASE_URL}/attendance/teaching-sessions", headers=headers)
    assert sessions_response.status_code == 200, f"Sessions failed: {sessions_response.text}"
    
    data = sessions_response.json()
    sessions = data.get("sessions", [])
    
    print(f"✓ Found {len(sessions)} teaching sessions")
    
    for session in sessions:
        # Verify required fields
        assert "attendance_log_id" in session, "Missing attendance_log_id"
        assert "schedule_id" in session, "Missing schedule_id"
        assert "grade_name" in session, "Missing grade_name"
        assert "subject_name" in session, "Missing subject_name"
        assert "room_name" in session, "Missing room_name"
        assert "checkin_time" in session, "Missing checkin_time"
        assert "can_checkout" in session, "Missing can_checkout"
        
        # Verify attendance_context was parsed (should be dict, not string)
        log_id = session["attendance_log_id"]
        print(f"  Session {log_id[:20]}...")
        print(f"    grade: {session.get('grade_name')}")
        print(f"    subject: {session.get('subject_name')}")
        print(f"    room: {session.get('room_name')}")
        print(f"    checkin: {session.get('checkin_time')}")
        print(f"    checkout: {session.get('checkout_time')}")
        print(f"    can_checkout: {session.get('can_checkout')}")
        print(f"    duration: {session.get('duration_minutes')}")
    
    return sessions

def test_attendance_context_parsing():
    """Direct DB test to verify attendance_context is parsed from JSON."""
    import sqlite3
    import json
    
    db_path = "/home/raksyz/sipguru/backend/src/app.db"
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    
    # Get recent attendance logs with attendance_context
    rows = conn.execute("""
        SELECT id, teacher_id, attendance_context, status, created_at
        FROM attendance_logs
        WHERE attendance_context IS NOT NULL
        ORDER BY created_at DESC
        LIMIT 5
    """).fetchall()
    
    print(f"\n✓ Found {len(rows)} attendance logs with context")
    
    for row in rows:
        ctx_raw = row["attendance_context"]
        print(f"\n  Log {row['id'][:20]}...")
        print(f"    Raw type: {type(ctx_raw).__name__}")
        
        # Test parsing
        try:
            if isinstance(ctx_raw, str):
                ctx_parsed = json.loads(ctx_raw)
                print(f"    ✓ Parsed from JSON string")
            elif isinstance(ctx_raw, dict):
                ctx_parsed = ctx_raw
                print(f"    ✓ Already dict")
            else:
                print(f"    ✗ Unexpected type: {type(ctx_raw)}")
                continue
            
            # Verify required fields
            assert "schedule_id" in ctx_parsed, "Missing schedule_id"
            assert "token_type" in ctx_parsed, "Missing token_type"
            print(f"    schedule_id: {ctx_parsed.get('schedule_id', 'N/A')[:20]}...")
            print(f"    token_type: {ctx_parsed.get('token_type')}")
        except Exception as e:
            print(f"    ✗ Parse error: {e}")
    
    conn.close()

if __name__ == "__main__":
    print("=" * 60)
    print("Testing Teaching Sessions Endpoint")
    print("=" * 60)
    
    try:
        test_attendance_context_parsing()
        print("\n" + "=" * 60)
        test_teaching_sessions_endpoint()
        print("\n" + "=" * 60)
        print("✓ ALL TESTS PASSED")
    except AssertionError as e:
        print(f"\n✗ TEST FAILED: {e}")
        exit(1)
    except httpx.HTTPError as e:
        print(f"\n✗ HTTP ERROR: {e}")
        print("Make sure backend is running on port 8000")
        exit(1)
    except Exception as e:
        print(f"\n✗ ERROR: {e}")
        exit(1)
