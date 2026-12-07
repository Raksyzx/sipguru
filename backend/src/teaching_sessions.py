"""Teaching-session receipts derived only from immutable attendance snapshots."""
from datetime import datetime, timedelta
import re

from src.attendance_history import WIB, attendance_time, enrich_record


_CLOCK = re.compile(r"\d{2}:\d{2}(?::\d{2})?\Z")


def teaching_session(log, now):
    """Reject incomplete/invalid entries rather than guessing from a live schedule."""
    record = enrich_record(dict(log))
    if record.get("status") not in ("on_time", "late") or record.get("token_type") != "entry":
        raise ValueError("Log bukan presensi masuk yang valid")
    if not record.get("schedule_id"):
        raise ValueError("Snapshot jadwal tidak tersedia")
    created = record.get("created_at")
    if not isinstance(created, str) or not re.search(r"[T ]\d{2}:\d{2}:\d{2}", created):
        raise ValueError("Waktu presensi tidak valid")
    checkin = attendance_time(created)
    # Ensure now is timezone-aware in WIB for comparison
    if now.tzinfo is None:
        now = now.replace(tzinfo=WIB)
    else:
        now = now.astimezone(WIB)
    if checkin > now:
        raise ValueError("Waktu presensi berada di masa depan")
    times = []
    for field in ("start_time", "end_time"):
        value = record.get(field)
        if not isinstance(value, str) or not _CLOCK.fullmatch(value):
            raise ValueError("Snapshot waktu jadwal tidak valid")
        times.append(datetime.strptime(value, "%H:%M:%S" if len(value) == 8 else "%H:%M").time())
    start, end = (datetime.combine(checkin.date(), value, WIB) for value in times)
    if start == end:
        raise ValueError("Durasi jadwal tidak valid")
    if end < start:
        end += timedelta(days=1)
    available = end - timedelta(minutes=10)
    checkout = record.get("checkout_time")
    duration = record.get("teaching_duration_minutes")
    if checkout is not None:
        checkout = attendance_time(checkout)
        if checkout < checkin or checkout > now or not isinstance(duration, int) or duration < 0:
            raise ValueError("Data checkout tidak valid")
    else:
        duration = None
    return {
        "attendance_log_id": record["id"],
        "schedule_id": record["schedule_id"],
        "grade_name": record.get("grade_name") or "",
        "subject_name": record.get("subject_name") or "",
        "room_name": record.get("room_name") or "",
        "start_time": record["start_time"],
        "end_time": record["end_time"],
        "checkin_time": checkin.isoformat(),
        "checkout_time": checkout.isoformat() if checkout is not None else None,
        "duration_minutes": duration,
        "teaching_duration_minutes": duration,
        "checkout_available_at": available.isoformat(),
        "can_checkout": checkout is None and now >= available,
    }
