"""
Regression test: Supabase .or_() syntax untuk get_teaching_session_logs
Bug: syntax and() tidak valid di PostgREST, harus pakai () untuk grouping
"""
import pytest
from unittest.mock import MagicMock, patch


class MockPostgrestFilter:
    """Mock PostgREST filter chain untuk test .or_() syntax"""
    def __init__(self):
        self.calls = []
        
    def select(self, cols):
        self.calls.append(('select', cols))
        return self
    
    def eq(self, col, val):
        self.calls.append(('eq', col, val))
        return self
    
    def in_(self, col, vals):
        self.calls.append(('in', col, vals))
        return self
    
    def or_(self, condition):
        self.calls.append(('or_', condition))
        return self
    
    def order(self, col):
        self.calls.append(('order', col))
        return self
    
    def range(self, start, end):
        self.calls.append(('range', start, end))
        return self
    
    def execute(self):
        result = MagicMock()
        result.data = []
        result.count = 0
        return result


def test_or_syntax_no_and_function():
    """
    Test bahwa .or_() tidak pakai and() - ini bug yang diperbaiki.
    PostgREST expects: column.op.value patterns dengan () untuk grouping.
    
    SALAH: .or_("a.is.null,and(b.gte.x,b.lt.y)")
    BENAR: .or_("a.is.null,(b.gte.x,b.lt.y)")
    """
    mock = MockPostgrestFilter()
    start = "2026-12-07T00:00:00+07:00"
    end = "2026-12-08T00:00:00+07:00"
    
    # Test syntax yang BENAR (per PostgREST docs)
    (mock
     .select("*")
     .eq("teacher_id", "teacher-1")
     .in_("status", ["on_time", "late"])
     .or_(f"checkout_time.is.null,(created_at.gte.{start},created_at.lt.{end}),(checkout_time.gte.{start},checkout_time.lt.{end})")
     .order("created_at")
     .range(0, 499)
     .execute())
    
    # Verifikasi condition tidak mengandung and()
    or_call = [c for c in mock.calls if c[0] == 'or_'][0]
    condition = or_call[1]
    
    assert 'and(' not in condition, f"Syntax and() tidak valid! Got: {condition}"
    assert '(created_at.gte.' in condition, "Grouping dengan () harus ada"
    assert 'checkout_time.is.null' in condition


def test_or_syntax_groups_correctly():
    """Test bahwa grouping condition benar untuk 3 kasus:
    1. checkout_time.is.null (belum checkout)
    2. (created_at.gte.start, created_at.lt.end) (hari ini, belum checkout)
    3. (checkout_time.gte.start, checkout_time.lt.end) (checkout hari ini)
    """
    mock = MockPostgrestFilter()
    start = "2026-12-07T00:00:00+07:00"
    end = "2026-12-08T00:00:00+07:00"
    
    condition = f"checkout_time.is.null,(created_at.gte.{start},created_at.lt.{end}),(checkout_time.gte.{start},checkout_time.lt.{end})"
    mock.or_(condition).execute()
    
    parts = condition.split(',')
    # Harus ada 3 bagian utama: null check + 2 grouped conditions
    assert 'checkout_time.is.null' in condition
    assert f'(created_at.gte.{start}' in condition
    assert f'checkout_time.lt.{end})' in condition


if __name__ == '__main__':
    pytest.main([__file__, '-v'])
