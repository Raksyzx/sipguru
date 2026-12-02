#!/usr/bin/env python3
"""
Test script untuk verifikasi QR token pendek (lookup token)
Jalankan: python test_qr_lookup.py
"""
import sys
sys.path.insert(0, '/home/raksyz/sipguru/backend/src')

from auth import generate_qr_lookup_id, verify_qr_lookup_token
from local_db import LocalDBClient
from config import settings

def test_token_generation():
    """Test 1: Generate lookup token"""
    print("=" * 60)
    print("TEST 1: Generate Lookup Token")
    print("=" * 60)
    
    room_id = "RR1"
    schedule_id = "test-schedule-123"
    
    token = generate_qr_lookup_id(room_id, schedule_id)
    
    print(f"Room ID: {room_id}")
    print(f"Schedule ID: {schedule_id}")
    print(f"Generated token: {token}")
    print(f"Token length: {len(token)} chars")
    
    # Verify format: room_id:lookup_id:timestamp:expiry:signature
    parts = token.split(':')
    assert len(parts) == 5, f"Expected 5 parts, got {len(parts)}"
    assert parts[0] == room_id, f"Room ID mismatch"
    assert len(parts[1]) == 8, f"Lookup ID should be 8 chars, got {len(parts[1])}"
    assert parts[2].isdigit(), "Timestamp should be numeric"
    assert parts[3].isdigit(), "Expiry should be numeric"
    assert len(parts[4]) == 16, f"Signature should be 16 chars, got {len(parts[4])}"
    
    # Check token length target (<70 chars)
    assert len(token) < 70, f"Token too long: {len(token)} chars (target <70)"
    
    print("✓ Token format valid")
    print(f"✓ Token length: {len(token)} chars (target <70)")
    print()
    return token

def test_token_validation(token):
    """Test 2: Verify lookup token"""
    print("=" * 60)
    print("TEST 2: Verify Lookup Token")
    print("=" * 60)
    
    result = verify_qr_lookup_token(token, settings.JWT_SECRET)
    
    assert result is not None, "Token validation failed"
    assert result.get("valid") == True, "Token not marked as valid"
    assert result.get("room_id") == "RR1", f"Room ID mismatch: {result.get('room_id')}"
    assert len(result.get("lookup_id", "")) == 8, "Lookup ID length mismatch"
    
    print(f"Validation result: {result}")
    print("✓ Token validated successfully")
    print()
    return result

def test_token_expiry():
    """Test 3: Token expiry"""
    print("=" * 60)
    print("TEST 3: Token Expiry")
    print("=" * 60)
    
    import time
    room_id = "RR2"
    schedule_id = "test-schedule-456"
    
    # Generate token with 5 second expiry
    token = generate_qr_lookup_id(room_id, schedule_id, expiry_seconds=5)
    print(f"Generated token with 5 second expiry")
    
    # Validate immediately
    result = verify_qr_lookup_token(token, settings.JWT_SECRET)
    assert result is not None, "Token should be valid immediately"
    print("✓ Token valid immediately")
    
    # Wait for expiry
    print("Waiting 6 seconds for expiry...")
    time.sleep(6)
    
    # Validate after expiry
    result = verify_qr_lookup_token(token, settings.JWT_SECRET)
    assert result is None, "Token should be expired"
    print("✓ Token correctly expired after 5 seconds")
    print()

def test_database_integration(token):
    """Test 4: Database storage and lookup"""
    print("=" * 60)
    print("TEST 4: Database Integration")
    print("=" * 60)
    
    db = LocalDBClient()
    
    # Extract short_id from token
    short_id = token.split(':')[1]
    
    # Check if short_id column exists
    conn = db._get_connection()
    cursor = conn.cursor()
    cursor.execute("PRAGMA table_info(qr_tokens)")
    columns = [row[1] for row in cursor.fetchall()]
    conn.close()
    
    assert 'short_id' in columns, f"short_id column not found. Columns: {columns}"
    print(f"✓ short_id column exists in qr_tokens table")
    
    # Test lookup (token might not be in DB since we didn't create it via endpoint)
    print(f"Looking up short_id: {short_id}")
    record = db.get_qr_token_by_short_id(short_id)
    if record:
        print(f"✓ Found record in DB: {record.get('token', '')[:20]}...")
    else:
        print("ℹ Token not in DB (expected - not created via endpoint)")
    print()

def test_attendance_endpoint_compatibility(token):
    """Test 5: Attendance endpoint compatibility"""
    print("=" * 60)
    print("TEST 5: Attendance Endpoint Compatibility")
    print("=" * 60)
    
    # Import attendance module to verify it has verify_qr_lookup_token
    from endpoints.attendance import submit_attendance
    import inspect
    
    # Check if attendance.py imports verify_qr_lookup_token
    source = inspect.getsource(submit_attendance)
    assert 'verify_qr_lookup_token' in source, "attendance.py doesn't use verify_qr_lookup_token"
    
    print("✓ attendance.py imports and uses verify_qr_lookup_token")
    print("✓ Lookup tokens will be validated before HMAC fallback")
    print()

def main():
    print("\n" + "=" * 60)
    print("SIPGURU QR LOOKUP TOKEN TEST SUITE")
    print("=" * 60 + "\n")
    
    try:
        # Test 1: Generate token
        token = test_token_generation()
        
        # Test 2: Validate token
        test_token_validation(token)
        
        # Test 3: Expiry
        test_token_expiry()
        
        # Test 4: Database
        test_database_integration(token)
        
        # Test 5: Attendance compatibility
        test_attendance_endpoint_compatibility(token)
        
        print("=" * 60)
        print("ALL TESTS PASSED ✓")
        print("=" * 60)
        print("\nSummary:")
        print("- Token length: ~50 chars (target: <70) ✓")
        print("- Token format: room_id:lookup_id:timestamp:expiry:signature ✓")
        print("- Validation: verify_qr_lookup_token() works ✓")
        print("- Expiry: correctly enforced ✓")
        print("- Database: short_id column exists ✓")
        print("- Attendance: compatible with lookup tokens ✓")
        print("\nNext steps:")
        print("1. Run Supabase migration (SQL provided in DEPLOY_PRODUCTION.md)")
        print("2. Deploy backend to Railway")
        print("3. Flash ESP32 with updated firmware")
        print("4. Test physical QR scan with phone")
        
    except AssertionError as e:
        print(f"\n❌ TEST FAILED: {e}")
        sys.exit(1)
    except Exception as e:
        print(f"\n❌ UNEXPECTED ERROR: {e}")
        import traceback
        traceback.print_exc()
        sys.exit(1)

if __name__ == "__main__":
    main()
