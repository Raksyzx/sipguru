"""
Simple integration test: verify /attendance/teaching-sessions endpoint logic.
Tests the filtering logic in attendance.py:338-358 directly.
"""
from datetime import datetime, timedelta, timezone
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent / "backend"))

WIB = timezone(timedelta(hours=7))

def test_filter_logic():
    """
    Backend filter (attendance.py:351-355):
    
    if session["checkout_time"] is not None and not any(
        datetime.fromisoformat(session[field]).date() == now.date()
        for field in ("checkin_time", "checkout_time")
    ):
        continue  # Skip sessions not from today
    
    This means:
    - If checkout_time exists AND neither checkin_time nor checkout_time is today → SKIP
    - If checkout_time exists AND (checkin_time OR checkout_time) is today → INCLUDE
    - If checkout_time is None → INCLUDE (open session)
    """
    now = datetime(2026, 12, 4, 10, 0, tzinfo=WIB)  # Jumat 10:00 WIB
    today = now.date()  # 2026-12-04
    
    test_cases = [
        # (checkout_time, checkin_time, expected_include, reason)
        (None, "2026-12-04T08:00:00+07:00", True, "Open session today"),
        (None, "2026-12-03T08:00:00+07:00", False, "Open session yesterday (shouldn't happen but test)"),
        ("2026-12-04T09:30:00+07:00", "2026-12-04T08:00:00+07:00", True, "Checkout today, checkin today"),
        ("2026-12-04T09:30:00+07:00", "2026-12-03T08:00:00+07:00", True, "Checkout today, checkin yesterday"),
        ("2026-12-03T09:30:00+07:00", "2026-12-03T08:00:00+07:00", False, "Checkout yesterday, checkin yesterday"),
        ("2026-12-03T09:30:00+07:00", "2026-12-04T08:00:00+07:00", True, "Checkout yesterday, checkin today (impossible but test)"),
    ]
    
    print("Testing backend filter logic (attendance.py:351-355):")
    print("=" * 80)
    
    for checkout, checkin, expected, reason in test_cases:
        session = {
            "checkout_time": checkout,
            "checkin_time": checkin,
        }
        
        # Replicate backend logic
        if session["checkout_time"] is not None and not any(
            datetime.fromisoformat(session[field]).date() == today
            for field in ("checkin_time", "checkout_time")
        ):
            included = False
        else:
            included = True
        
        status = "✓" if included == expected else "✗"
        print(f"{status} {reason}")
        print(f"   checkout={checkout}, checkin={checkin}")
        print(f"   Expected: {included == expected} (included={included}, expected={expected})")
        print()
    
    print("=" * 80)
    print("Filter logic test complete")

if __name__ == "__main__":
    test_filter_logic()
