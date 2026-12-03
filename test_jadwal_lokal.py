#!/usr/bin/env python3
"""
Test lokal: tambah jadwal dan verifikasi muncul di dashboard admin.
"""
import requests
import json

BASE = "http://localhost:8000/api"

def login():
    r = requests.post(f"{BASE}/auth/login", json={"email": "admin@sipguru.com", "password": "admin123"})
    r.raise_for_status()
    d = r.json()
    print(f"✓ Login: user_id={d.get('user_id','?')[:8]}, role={d.get('role')}")
    return d["access_token"]

def get_schedules(token):
    r = requests.get(f"{BASE}/admin/grade-schedules", headers={"Authorization": f"Bearer {token}"})
    r.raise_for_status()
    d = r.json()
    return d.get("grade_schedules", [])

def add_schedule(token, grade_id, subject_id, teacher_id, day="Senin", start="07:00", end="09:00", room_id=None):
    payload = {
        "grade_id": grade_id,
        "subject_id": subject_id,
        "teacher_id": teacher_id,
        "day_of_week": day,
        "start_time": start,
        "end_time": end,
        "room_id": room_id
    }
    r = requests.post(f"{BASE}/admin/grade-schedules", headers={"Authorization": f"Bearer {token}"}, json=payload)
    print(f"POST status={r.status_code}")
    if r.status_code != 200:
        print(f"ERROR: {r.text}")
        return None
    d = r.json()
    print(f"✓ Schedule created: {d}")
    return d.get("schedule_id")

def main():
    print("=== TEST LOKAL: JADWAL KELAS ===\n")
    
    token = login()
    
    # GET jadwal awal
    sched = get_schedules(token)
    print(f"\n📊 Jadwal SEBELUM: {len(sched)}")
    for s in sched[:5]:
        print(f"  - {s['day_of_week']} {s['grade_name']} • {s['subject_name']} ({s['teacher_name']})")
    if len(sched) > 5:
        print(f"  ... dan {len(sched)-5} lainnya")
    
    # Ambil data untuk tes
    print("\n📋 Mengambil data untuk tes...")
    grades = requests.get(f"{BASE}/admin/grades", headers={"Authorization": f"Bearer {token}"}).json().get("grades", [])
    subjects = requests.get(f"{BASE}/admin/subjects", headers={"Authorization": f"Bearer {token}"}).json().get("subjects", [])
    teachers = requests.get(f"{BASE}/admin/teachers", headers={"Authorization": f"Bearer {token}"}).json().get("teachers", [])
    
    if not grades or not subjects or not teachers:
        print("❌ Data tidak lengkap!")
        return
    
    print(f"  {len(grades)} kelas, {len(subjects)} mapel, {len(teachers)} guru")
    
    # Tambah jadwal baru
    print("\n➕ Menambah jadwal baru...")
    grade = grades[0]
    subject = subjects[0]
    teacher = teachers[0]
    
    new_id = add_schedule(token, grade["id"], subject["id"], teacher["id"], day="Senin", start="10:00", end="12:00")
    
    if not new_id:
        print("❌ Gagal menambah jadwal!")
        return
    
    # GET jadwal setelah tambah
    print("\n📊 Jadwal SETELAH:")
    sched2 = get_schedules(token)
    print(f"  Total: {len(sched2)}")
    
    # Cek apakah jadwal baru ada
    found = [s for s in sched2 if s["id"] == new_id]
    if found:
        print(f"✓ Jadwal baru MUNCUL di list:")
        for s in found:
            print(f"  → {s['day_of_week']} {s['grade_name']} • {s['subject_name']} ({s['teacher_name']})")
    else:
        print(f"❌ Jadwal baru TIDAK MUNCUL di list!")
        print(f"   ID jadwal baru: {new_id}")
        print(f"   Total jadwal di API: {len(sched2)}")
        print("\n🔍 Cek semua jadwal:")
        for s in sched2:
            print(f"  - {s['id'][:12]}... {s['day_of_week']} {s['grade_name']} • {s['subject_name']}")
    
    # Verifikasi langsung ke database
    print("\n🔎 Verifikasi database SQLite...")
    import sqlite3
    con = sqlite3.connect("/home/raksyz/sipguru/backend/src/app.db")
    con.row_factory = sqlite3.Row
    row = con.execute("SELECT * FROM grade_schedules WHERE id = ?", (new_id,)).fetchone()
    if row:
        print(f"✓ Jadwal ADA di database: {dict(row)}")
    else:
        print(f"❌ Jadwal TIDAK ADA di database!")
    con.close()

if __name__ == "__main__":
    main()
