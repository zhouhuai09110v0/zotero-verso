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
    HAVE_PYMUPDF = True
except ImportError:  # the helpers below never touch PyMuPDF; only the module-level alias needs a name
    stub = types.ModuleType("pymupdf")
    stub.Rect = type("Rect", (), {})
    sys.modules["pymupdf"] = stub
    HAVE_PYMUPDF = False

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



@unittest.skipUnless(HAVE_PYMUPDF, "needs PyMuPDF")
class Tables(unittest.TestCase):
    def line(self, text, x0, y0, h=8.0, w=None):
        return (text, il.R(x0, y0, x0 + (w or 4.2 * len(text)), y0 + h))

    def test_notation_rows_with_subscripts(self):
        # Table 1 "Notation": one row per symbol, rows as tight as a wrapped cell's leading, and
        # subscripted symbols whose taller boxes overlap their neighbours (pX, pY / qX, qY)
        rows = [("β", "e-channel competition"), ("pX, pY", "Prices charged at the e-tailers"),
                ("qX, qY", "Demand at the e-tailers"), ("RR, RA, AA", "e-channel configurations"),
                ("α*AA, α*RA", "Equilibrium fees charged by the e-tailers in the AA and RA")]
        lines = [self.line("Notation", 28, 20), self.line("Meaning", 200, 20)]
        y = 40
        for sym, meaning in rows:
            tall = "X" in sym or "*" in sym
            lines.append(self.line(sym, 28, y - (1.5 if tall else 0), 11 if tall else 8))
            lines.append(self.line(meaning, 120, y))
            y += 10
        lines.append(self.line("configurations", 128, y))  # the last meaning wraps
        out = il.table_rows(lines)
        self.assertEqual([r[0] for r in out], ["Notation | Meaning"] + ["%s | %s" % r for r in rows[:-1]] +
                         ["α*AA, α*RA | Equilibrium fees charged by the e-tailers in the AA and RA configurations"])
        cells = [c[0] for c in il.table_cells(lines)]
        self.assertIn("Prices charged at the e-tailers", cells)
        for sym in ("pX, pY", "qX, qY", "RR, RA, AA", "α*AA, α*RA"):
            self.assertNotIn(sym, cells)  # notation stays as printed

    def test_grouped_rows_with_indented_items(self):
        # Table 2: group headings, indented items, a "–" row of percentages under each item,
        # and an item label that wraps ("Laptop" / "computer")
        lines = [self.line("Household appliance", 42, 20), self.line("Electric kettle", 62, 30),
                 self.line("1.1 L and below", 200, 30), self.line("1.5 above", 300, 30),
                 self.line("–", 62, 40), self.line("17.7%", 200, 40), self.line("48.1%", 300, 40),
                 self.line("Laptop", 62, 50), self.line("13 inch below", 200, 50), self.line("15 above", 300, 50),
                 self.line("computer", 66, 60), self.line("–", 62, 72), self.line("2.7%", 200, 72), self.line("12.8%", 300, 72)]
        out = [r[0] for r in il.table_rows(lines)]
        self.assertEqual(out, ["Household appliance", "Electric kettle | 1.1 L and below | 1.5 above",
                               "– | 17.7% | 48.1%", "Laptop computer | 13 inch below | 15 above", "– | 2.7% | 12.8%"])

    def test_table_words(self):
        for t in ("Price for core product", "1.1 L and below", "Notation"):
            self.assertTrue(il.is_table_words(t), t)
        for t in ("pX, pY", "w*RR, w*RA", "RR, RA, AA", "500 ml", "2–4 L", "ha", "17.7%"):
            self.assertFalse(il.is_table_words(t), t)


if __name__ == "__main__":
    unittest.main()
