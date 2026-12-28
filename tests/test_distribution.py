"""Release checks that use local files and generated data only."""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import unittest
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "server/ai-research"
COLLECTOR = ROOT / "tools/collector"
DATA = SITE / "backend/app/data"


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def sample(path):
    return dict(line.split("=", 1) for line in path.read_text(encoding="utf-8").splitlines()
                if line and not line.startswith("#"))


class DistributionTests(unittest.TestCase):
    def test_licenses_and_vendored_assets(self):
        for path in ("LICENSE", "NOTICE", "LICENSES/AIHOT-MIT.txt",
                     "LICENSES/AIHOT-NOTICE.txt", "assets/og-fonts/LICENSE"):
            self.assertTrue((COLLECTOR / path).stat().st_size)
        for name in ("LICENSE", "NOTICE", "LICENSES/ECharts-LICENSE.txt", "LICENSES/ECharts-NOTICE.txt"):
            self.assertTrue((ROOT / name).stat().st_size)
        bundle = (SITE / "frontend/echarts.min.js").read_bytes()
        self.assertEqual(hashlib.sha256(bundle).hexdigest(),
                         "42f8329d989b6f6539dd2b15bbdf0d82025762ac112fbb60dc57b27d7bcf3946")

    def test_tracked_files_only(self):
        if not (ROOT / ".git").exists():
            self.skipTest("Git inventory is only available in a checkout")
        raw = subprocess.check_output(["git", "ls-files", "--stage", "-z"], cwd=ROOT)
        self.assertTrue(raw)
        for item in raw.rstrip(b"\0").split(b"\0"):
            meta, path = item.decode().split("\t", 1)
            self.assertIn(meta.split()[0], {"100644", "100755"}, path)
            name = Path(path)
            self.assertFalse(set(name.parts) & {
                ".ssh", "secrets", "credentials", "backups", ".data", "node_modules", "__pycache__",
            }, path)
            self.assertNotIn(name.name, {".npmrc", ".netrc", "id_rsa", "id_ed25519", "known_hosts"})
            if name.name != ".env.example":
                self.assertFalse(name.name.startswith(".env"))
                self.assertNotRegex(name.name, r"(?i)\.(?:key|pfx|pem|p12|dump|log|zip|tgz|env|db|sqlite\d*|bak)$")

    def test_source_addresses_are_inert(self):
        rows = read_json(COLLECTOR / "industry/sources.json")["sources"]
        self.assertEqual(len(rows), 5)
        for item in rows:
            self.assertIs(item["enabled"], False)
            self.assertRegex(item["id"], r"^(?:demo-(?:brief|notices)|app-demo-[abc]-appgallery)$")
            addresses = re.findall(r'https?://[^"\s]+', json.dumps(item))
            self.assertTrue(addresses)
            for url in addresses:
                self.assertTrue(urlsplit(url).hostname.endswith(".invalid"))

    def test_runtime_profiles_have_no_contact_or_subscription_records(self):
        self.assertEqual(read_json(DATA / "companies.json"), {"companies": [], "memberships": []})
        self.assertEqual(read_json(DATA / "people.json"), {"people": []})
        issuers = read_json(DATA / "issuer-sites.json")
        self.assertFalse(issuers["accounts"])
        self.assertTrue(all(x["issuer_site"] is None for x in issuers["sites"].values()))
        self.assertEqual(len(read_json(DATA / "app_feature_catalog.json")["features"]), 48)
        rows = read_json(DATA / "app_catalog.json")
        self.assertEqual({a["source_id"] for a in rows}, {"app-demo-a", "app-demo-b"})
        for item in rows:
            self.assertTrue(item["broker"].startswith("示例"))
            self.assertTrue(urlsplit(item["url"]).hostname.endswith(".invalid"))
            self.assertFalse(item["screenshots"] or item["icon"])
        for file in ("apple-related.json", "apple-observed.json"):
            for item in read_json(DATA / file):
                self.assertTrue(item["bundle"].startswith("invalid.example."))
        for file in ("android-identities.json", "android-observed.json"):
            for item in read_json(DATA / file).values():
                self.assertTrue(item["package"].startswith("invalid.example."))

    def test_services_are_local_and_dormant(self):
        for folder in (SITE, COLLECTOR):
            values = sample(folder / ".env.example")
            for name in ("POSTGRES_PASSWORD", "ADMIN_PASSWORD"):
                self.assertEqual(values[name], "")
            compose = (folder / "docker-compose.yml").read_text(encoding="utf-8")
            self.assertEqual(len(re.findall(r"^ +ports:", compose, re.M)), 1)
            self.assertIn("127.0.0.1:", compose)
            self.assertNotRegex(compose, r"(?i)privileged:|network_mode:\s*host|docker\.sock")
        self.assertEqual(sample(SITE / ".env.example")["JWT_SECRET"], "")
        self.assertIn("internal: true", (SITE / "docker-compose.yml").read_text(encoding="utf-8"))
        self.assertTrue(all(values[k] == "false" for k in ("COLLECT_ENABLED", "MODEL_CALLS_ENABLED")))
        self.assertTrue(all(not v for k, v in values.items() if k.startswith("LLM_")))

    def test_first_run_only(self):
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)
            (directory / ".env.example").write_bytes((SITE / ".env.example").read_bytes())
            cmd = [sys.executable, str(SITE / "scripts/init_env.py")]
            once = subprocess.run(cmd, cwd=temp, capture_output=True, check=True)
            path = directory / ".env"
            before = path.read_bytes()
            if os.name == "posix":
                self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
            config = sample(path)
            self.assertEqual(len(set(config.values())), 3)
            for value in config.values():
                self.assertTrue(re.fullmatch("[a-f0-9]{64}", value))
                self.assertNotIn(value.encode(), once.stdout + once.stderr)
            self.assertNotEqual(subprocess.run(cmd, cwd=temp, capture_output=True).returncode, 0)
            self.assertEqual(path.read_bytes(), before)

    def test_read_only_ci(self):
        workflows = list((ROOT / ".github/workflows").glob("*.y*ml"))
        self.assertEqual({p.stem for p in workflows}, {"research", "collector", "distribution"})
        for file in workflows:
            text = file.read_text(encoding="utf-8")
            self.assertIn("contents: read", text)
            self.assertIn("persist-credentials: false", text)
            self.assertNotRegex(text, r"(?i)pull_request_target|self-hosted|secrets[.\[]|: write\b")
            for use in re.findall(r"uses:\s*(\S+)", text):
                self.assertRegex(use, r"^actions/[\w-]+@[a-f0-9]{40}$")
            for target in re.findall(r"runs-on:\s*(\S+)", text):
                self.assertEqual(target, "ubuntu-24.04")

    def test_json_and_json_lines(self):
        for folder in (DATA, SITE / "frontend/assets", COLLECTOR / "industry"):
            for path in folder.glob("*.json"):
                read_json(path)
            for path in folder.glob("*.jsonl"):
                for line in path.read_text(encoding="utf-8").splitlines():
                    if line:
                        json.loads(line)


if __name__ == "__main__":
    unittest.main()
