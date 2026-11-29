"""Unit tests for the pure text helpers of content/interleave.py.

Run: python3 -m unittest discover -s tests   (PyMuPDF is optional: a stub stands in when it is missing)
"""
import os
import sys
import types
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
CONTENT = os.path.join(os.path.dirname(HERE), "content")
sys.path.insert(0, CONTENT)
sys.dont_write_bytecode = True

try:
    import pymupdf  # noqa: F401
except ImportError:  # the helpers below never touch PyMuPDF; only the module-level alias needs a name
    stub = types.ModuleType("pymupdf")
    stub.Rect = type("Rect", (), {})
    sys.modules["pymupdf"] = stub

import interleave as il  # noqa: E402


class Compiles(unittest.TestCase):
    def test_all_scripts_compile(self):
        for name in ("interleave.py", "p2z_runner.py", "setup_check.py"):
            with self.subTest(name):
                with open(os.path.join(CONTENT, name), encoding="utf-8") as f:
                    compile(f.read(), name, "exec")


class Pages(unittest.TestCase):
    def test_parse_pages(self):
        self.assertEqual(il.parse_pages("", 4), [0, 1, 2, 3])
        self.assertEqual(il.parse_pages("1,3", 4), [0, 2])
        self.assertEqual(il.parse_pages("2-", 4), [1, 2, 3])
        self.assertEqual(il.parse_pages("-2", 4), [0, 1])
        self.assertEqual(il.parse_pages("3-9, 1, 1", 4), [0, 2, 3])
        self.assertEqual(il.parse_pages("7", 4), [])


class Text(unittest.TestCase):
    def test_math_chars(self):
        for c in "αΣ∑≤∈∗�":
            self.assertTrue(il.is_math_char(c), c)
        for c in "aZ1,(中":
            self.assertFalse(il.is_math_char(c), c)

    def test_figure_labels(self):
        self.assertEqual(il.clean_label("0 0 Normalized retailer cash level 1.0"), "Normalized retailer cash level")
        self.assertEqual(il.label_key("Cash-Level (%)"), "cashlevel")
        self.assertTrue(il.worth_translating("Demand"))
        self.assertFalse(il.worth_translating("0.5 1.0 x"))

    def test_metadata_is_not_translated(self):
        self.assertTrue(il.is_metadata("Received: 12 March 2024 / Accepted: 3 June 2024"))
        self.assertTrue(il.is_metadata("jane.doe@example.edu"))
        self.assertTrue(il.is_metadata("https://doi.org/10.1287/mnsc.2024.01234"))
        self.assertFalse(il.is_metadata("We study how trade credit affects the retailer's inventory decision in a two-echelon supply chain."))

    def test_tex_normalize(self):
        self.assertEqual(il.tex_normalize(r"a \ge b \label{eq1}"), r"a \geq b ")
        self.assertEqual(il.tex_normalize(r"x = 1 \tag{3}"), r"x = 1 \qquad (3)")
        self.assertEqual(il.tex_normalize(r"\dfrac{a}{b}"), r"\frac{a}{b}")
        variants = list(il.tex_variants(r"\left( \text{cost} \right)"))
        self.assertIn(r"( \mathrm{cost} )", [v.strip() for v in variants])


if __name__ == "__main__":
    unittest.main()
