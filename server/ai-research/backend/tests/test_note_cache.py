"""原文解析可以复用，身份、归期和核验状态不能串用。"""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
import unittest
from unittest.mock import Mock

from app.app_features import _note_matches, note_matches
from app.practices import _disclosures
from app.release_notes import NoteCache


class NoteCacheTests(unittest.TestCase):
    def test_empty_and_positive_results_are_independent_for_both_readers(self):
        cache = NoteCache()
        for first, second in [(0, 1), (1, 0)]:
            for a in [(), (("批量展期", ("margin_contract",)),)]:
                for b in [(), (("展期", ("extension",)),)]:
                    cache.clear()
                    calls = [Mock(return_value=a), Mock(return_value=b)]
                    for i in (first, second, second, first):
                        self.assertEqual(cache.read(i, calls[i], "同一份说明", "1.3"), (a, b)[i])
                    self.assertEqual([p.call_count for p in calls], [1, 1])
                    self.assertEqual(len(cache._values), 1)
                    self.assertEqual(cache._bytes, cache._size(a) + cache._size(b))

    def test_version_scope_revisions_and_original_whitespace(self):
        mixed = "V3.1 支持两融批量展期 v3.0 修复部分问题"
        self.assertTrue(note_matches(mixed, "3.1"))
        self.assertFalse(note_matches(mixed, "3.0"))
        self.assertFalse(note_matches(mixed.replace("支持", "不支持"), "3.1"))
        normal = "两融支持批量展期"
        cache = NoteCache()
        read = Mock(wraps=_note_matches)
        for raw, version in [(normal, "1"), (normal, "2"), (normal.replace("支持", "支持 "), "2")]:
            self.assertEqual(cache.read(0, read, raw, version), _note_matches(raw, version))
        self.assertEqual(read.call_count, 2)
        self.assertFalse(any(normal in str(k) for k in cache._values))

    def test_overflow_stays_bounded_without_truncating_a_scan(self):
        cache = NoteCache(limit=120)
        fn = Mock(wraps=_note_matches)
        data = [f"支持两融合约展期，序号{i}" for i in range(350)]
        expected = [_note_matches(line, "1") for line in data]
        self.assertTrue(all(expected))
        for _ in range(3):
            fn.reset_mock()
            self.assertEqual([cache.read(0, fn, line, "1") for line in data], expected)
            self.assertLessEqual(len(cache._values), 120)
            self.assertEqual(cache._bytes, sum(cache._size(value) for row in cache._values.values()
                                               for value in row))
        self.assertLess(fn.call_count, 300)

    def test_no_retention_of_long_notes_or_oversize_quotes(self):
        normal = "支持两融合约展期"
        for notes, version, budget in [(normal * 180, "1.0", 100000),
                                       (normal, "1" * 121, 100000), (normal, "1", 4)]:
            cache = NoteCache(quote_budget=budget)
            self.assertEqual(cache.read(1, _disclosures, notes, version), _disclosures(notes, version))
            self.assertEqual((len(cache._values), cache._bytes), (0, 0))

    def test_concurrent_readers_charge_once_and_do_not_hold_lock_while_parsing(self):
        cache = NoteCache()
        gate = Barrier(4, timeout=5)
        def parallel(slot):
            def parse(text, version):
                gate.wait()
                return ((text, (str(slot),)),)
            return cache.read(slot, parse, "原句", "3")
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(parallel, (0, 1, 1, 0)))
        self.assertEqual(results[:2], results[:1:-1])
        self.assertNotEqual(*results[:2])
        self.assertEqual(cache._bytes, sum(cache._size(row) for row in results[:2]))
        self.assertEqual(len(cache._values), 1)
