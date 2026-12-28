import unittest
from unittest.mock import patch

import app


class RenderLimits(unittest.TestCase):
    def setUp(self):
        app.CACHE.clear()
        app.APPGALLERY_CACHE.clear()
        self.addCleanup(app.CACHE.clear)
        self.addCleanup(app.APPGALLERY_CACHE.clear)

    def test_combined_budget_and_oversize(self):
        small = (1, "x" * 1500)
        gallery = (2, 200, {"raw": ["y" * 1500]})
        with patch.object(app, "CACHE_BUDGET", 2300):
            app._remember(app.CACHE, "a", small)
            self.assertIn("a", app.CACHE)
            app._remember(app.APPGALLERY_CACHE, "b", gallery)
            self.assertNotIn("a", app.CACHE)
            with patch.object(app, "_render", return_value="z" * 4000) as render:
                for _ in range(2):
                    self.assertEqual(app.handle_render("url=https://example.org"), (200, "z" * 4000))
                self.assertEqual(render.call_count, 2)
            self.assertIn("b", app.APPGALLERY_CACHE)

    def test_entry_count_and_refresh(self):
        with patch.object(app, "CACHE_BUDGET", 100000):
            for i in range(40):
                app._remember(app.CACHE, str(i), (i, "data"))
            app._remember(app.CACHE, "0", (40, "updated"))
            app._remember(app.CACHE, "40", (41, "new"))
            self.assertEqual(len(app.CACHE), 40)
            self.assertNotIn("1", app.CACHE)
            self.assertEqual(app.CACHE["0"][1], "updated")

    def test_optional_image_suppression(self):
        for enabled in (False, True):
            with patch.object(app, "SKIP_IMAGES", enabled):
                self.assertEqual("--blink-settings=imagesEnabled=false" in app._browser_args(), enabled)
