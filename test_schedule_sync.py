#!/usr/bin/env python3
"""
Reproduksi bug: Jadwal berhasil disimpan (notifikasi sukses) tapi tidak muncul di dashboard.
Tes ini:
1. POST jadwal baru ke backend lokal
2. GET ulang jadwal
3. Verifikasi jadwal baru ada di list
"""
import requests
import time
import sys

BASE_URL = "http://localhost:8000/api"
ADMIN_EMAIL = "admin@sipguru.com"
ADMIN_PASSWORD = "admin123"

def login():
    """Login admin, return headers dengan auth token."""
    resp = requests.post(f"{BASE_URL}/auth/login", json={
        "email": ADMIN_EMAIL,
        "password": ADMIN_PASSWORD
    })
    if resp.status_code != 200:
        print(f"❌ Login gagal: {resp.status_code} {resp.json()}")
        sys.exit(1)
    data = resp.json()
    token = data.get("access_token")
    if not token:
        print(f"❌ Tidak ada access_token: {data}")
        sys.exit(1)
    print(f"✓ Login berhasil, token: {token[:30]}...")
    return {"Authorization": f"Bearer {token}"}

def get_entities(headers):
    """Ambil grade, subject, teacher, room untuk tes."""
    grades = requests.get(f"{BASE_URL}/admin/grades", headers=headers).json().get("grades", [])
    subjects = requests.get(f"{BASE_URL}/admin/subjects", headers=headers).json().get("subjects", [])
    teachers = requests.get(f"{BASE_URL}/admin/teachers", headers=headers).json().get("teachers", [])
    rooms = requests.get(f"{BASE_URL}/admin/rooms", headers=headers).json().get("rooms", [])
    
    if not grades or not subjects or not teachers:
        print(f"❌ Data tidak lengkap: {len(grades)} grades, {len(subjects)} subjects, {len(teachers)} teachers")
        sys.exit(1)
    
    print(f"✓ Data: {len(grades)} kelas, {len(subjects)} mapel, {len(teachers)} guru, {len(rooms)} ruangan")
    return grades[0], subjects[0], teachers[0], rooms[0] if rooms else None

def create_schedule(headers, grade_id, subject_id, teacher_id, room_id=None):
    """POST jadwal baru."""
    payload = {
        "grade_id": grade_id,
        "subject_id": subject_id,
        "teacher_id": teacher_id,
        "day_of_week": "Rabu",
        "start_time": "08:00",
        "end_time": "10:00",
        "room_id": room_id
    }
    print(f"→ POST /admin/grade-schedules: {payload}")
    resp = requests.post(f"{BASE_URL}/admin/grade-schedules", headers=headers, json=payload)
    if resp.status_code != 200:
        print(f"❌ POST gagal: {resp.status_code} {resp.json()}")
        return None
    result = resp.json()
    schedule_id = result.get("schedule_id")
    print(f"✓ Jadwal dibuat, schedule_id: {schedule_id}")
    return schedule_id

def get_schedules(headers):
    """GET semua jadwal."""
    resp = requests.get(f"{BASE_URL}/admin/grade-schedules", headers=headers)
    if resp.status_code != 200:
        print(f"❌ GET gagal: {resp.status_code} {resp.json()}")
        return []
    data = resp.json()
    schedules = data.get("grade_schedules", [])
    print(f"✓ GET {len(schedules)} jadwal")
    return schedules

def main():
    print("="*60)
    print("REPRODUKSI BUG: Jadwal berhasil disimpan tapi tidak muncul")
    print("="*60)
    
    # Login
    headers = login()
    
    # Ambil data untuk tes
    grade, subject, teacher, room = get_entities(headers)
    print(f"\nMenggunakan: Kelas={grade['name']}, Mapel={subject['name']}, Guru={teacher['name']}, Ruangan={room['name'] if room else 'None'}")
    
    # GET jadwal sebelum tambah
    print("\--- SEBELUM TAMBAH JADWAL ---")
    schedules_before = get_schedules(headers)
    count_before = len(schedules_before)
    
    # Tambah jadwal
    print("\--- MENAMBAH JADWAL ---")
    schedule_id = create_schedule(headers, grade['id'], subject['id'], teacher['id'], room['id'] if room else None)
    if not schedule_id:
        print("❌ Tes berhenti: jadwal tidak dibuat")
        sys.exit(1)
    
    # GET jadwal setelah tambah
    print("\--- SETELAH TAMBAH JADWAL ---")
    schedules_after = get_schedules(headers)
    count_after = len(schedules_after)
    
    # Verifikasi
    print("\=== HASIL ===")
    print(f"Jadwal sebelum: {count_before}")
    print(f"Jadwal setelah: {count_after}")
    
    # Cek apakah jadwal baru ada
    found = any(s['id'] == schedule_id for s in schedules_after)
    
    if count_after > count_before and found:
        print("✓ SUKSES: Jadwal baru muncul di list")
        # Print jadwal yang baru
        new_schedules = [s for s in schedules_after if s['id'] == schedule_id]
        for s in new_schedules:
            print(f"  → {s['grade_name']} • {s['subject_name']} ({s['day_of_week']} {s['start_time']}-{s['end_time']}) Guru: {s['teacher_name']}")
        sys.exit(0)
    elif count_after == count_before:
        print("❌ BUG TERREPRODUKSI: Jumlah jadwal tidak bertambah!")
        print("   Backend mungkin berhasil simpan, tapi GET tidak mengembalikan data baru.")
        sys.exit(2)
    elif not found:
        print("❌ BUG TERREPRODUKSI: Jadwal dibuat tapi tidak ada di list GET!")
        sys.exit(3)
    else:
        print(f"? ANEH: count_before={count_before}, count_after={count_after}, found={found}")
        sys.exit(4)

if __name__ == "__main__":
    main()
