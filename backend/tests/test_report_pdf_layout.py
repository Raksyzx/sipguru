"""Regression checks against the real PDF download, including rendered coordinates."""

import io
import sqlite3

import pdfplumber
import pytest

from test_report_checkout_exports import (
    EXPORT_HEADERS, api, download, entry, forbid_network,
)


def compact(value):
    # ReportLab can wrap inside words; retain every non-whitespace character.
    return "".join(value.split())


def assert_page_layout(page):
    assert page.width == pytest.approx(841.8898, abs=0.01)
    assert page.height == pytest.approx(595.2756, abs=0.01)
    assert page.chars, "PDF must contain actual text"
    for item in [*page.chars, *page.edges]:
        assert item["x0"] >= 24, f"Content outside left margin: {item}"
        assert item["x1"] <= page.width - 24, f"Content outside right margin: {item}"
        assert item["top"] >= 24, f"Content outside top margin: {item}"
        assert item["bottom"] <= page.height - 24, f"Content outside bottom margin: {item}"
    tables = page.find_tables()
    assert len(tables) == 1
    table = tables[0]
    # SimpleDocTemplate's frame adds 6pt padding inside each 24pt page margin.
    assert table.bbox[0] >= 30 - 0.01
    assert table.bbox[2] <= page.width - 30 + 0.01
    rows = table.extract()
    assert [compact(cell) for cell in rows[0]] == [compact(h) for h in EXPORT_HEADERS]
    return rows[1:]


def test_pdf_all_columns_and_saved_checkout_fit_inside_page(api):
    log_id = entry(api)
    receipt = api.client.post("/api/attendance/checkout", json={"attendance_log_id": log_id})
    assert receipt.status_code == 200, receipt.text
    assert receipt.json()["checkout_time"] == "2026-12-03T21:00:00+07:00"
    assert receipt.json()["teaching_duration_minutes"] == 59

    response = download(api, "pdf")
    assert response.headers["content-type"] == "application/pdf"
    assert response.headers["content-disposition"].endswith(
        'history_absensi_2026-12-03_to_2026-12-03.pdf"'
    )
    assert response.content.startswith(b"%PDF-")
    with pdfplumber.open(io.BytesIO(response.content)) as pdf:
        assert len(pdf.pages) == 1
        rows = assert_page_layout(pdf.pages[0])
        assert len(rows) == 1
        assert [compact(cell) for cell in rows[0]] == [compact(value) for value in [
            "2026-12-03", "20:00:30", "001-teacher-1", "Guru Laporan",
            "Rekayasa Perangkat Lunak", "X RPL", "Matematika", "Lab Snapshot",
            "on_time", "0", "2026-12-03 21:00:00", "59",
        ]]


def test_pdf_multipage_repeats_all_headers_without_clipping_long_cells(api):
    teacher = "Guru Dengan Nama Panjang Untuk Verifikasi Sampai Akhir Nama"
    nip = "NIP" + "1234567890" * 5
    contexts = []
    for index in range(50):
        context = {
            "jurusan_name": "Rekayasa Perangkat Lunak dan Teknologi Informasi Sampai Akhir Jurusan",
            "grade_name": "XII RPL Kelas Dengan Nama Panjang Sampai Akhir Kelas",
            "subject_name": "Matematika & Logika <Lanjut> dengan Pengayaan Sampai Akhir Pelajaran",
            "room_name": f"Lab{index:03d}" + "ABCDEFGHIJKLMNOPQRSTUVWXYZ" * 3,
        }
        contexts.append(context)
        entry(api, log_id=f"pdf-{index:03d}", context=context,
              checkout_time="2026-12-03T14:00:17Z", minutes=59)
    with sqlite3.connect(api.db.db_path) as connection:
        connection.execute("UPDATE users SET name = ?, nip = ? WHERE id = 'teacher-1'", (teacher, nip))

    response = download(api, "pdf")
    with pdfplumber.open(io.BytesIO(response.content)) as pdf:
        assert len(pdf.pages) >= 3
        rows = []
        for page in pdf.pages:
            page_rows = assert_page_layout(page)
            assert page_rows, "No header-only or blank pages"
            rows.extend(page_rows)
        expected = [[compact(value) for value in [
            "2026-12-03", "20:00:30", nip, teacher,
            context["jurusan_name"], context["grade_name"], context["subject_name"],
            context["room_name"], "on_time", "0", "2026-12-03 21:00:17", "59",
        ]] for context in contexts]
        assert len(rows) == 50
        assert sorted([compact(cell) for cell in row] for row in rows) == sorted(expected)
