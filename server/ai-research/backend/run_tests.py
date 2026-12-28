"""Run the historical regression suite with offline product fixtures in a temporary directory."""
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent
FIXTURES = ROOT / "tests/fixtures/offline-products.json"


def test_profile():
    """Exercise the multi-page organization directory without depending on live data."""
    fixtures = json.loads(FIXTURES.read_text(encoding="utf-8"))
    review = fixtures["issuer-sites"]
    for i in range(64):
        suffix = f"{i:03d}"
        source = "app-mock-" + suffix
        app = dict(fixtures["app_catalog"][0], source_id=source, trackId="81001" + suffix,
                   app_name="演示终端" + suffix, full_name="演示终端" + suffix, broker="虚构证券" + suffix,
                   seller="示例发行方甲" + suffix, url="https://example.invalid/mock/" + suffix)
        fixtures["app_catalog"].append(app)
        review["sites"][source] = dict(track=app["trackId"], publisher="91101" + suffix,
                                       artist=app["seller"], seller=app["seller"], title=app["app_name"],
                                       bundle="invalid.example.mock" + suffix, issuer_site=None)
        review["accounts"].append(dict(name="虚构账号" + suffix, group="margin", status="pending_identity"))
    return fixtures


def main():
    env = dict(os.environ, DATABASE_URL="sqlite:///:memory:",
               LEGACY_TEXT_BASE_URL="http://model-gateway:19001/v1", LEGACY_TEXT_MODEL="example-model",
               JWT_SECRET=secrets.token_hex(32), ADMIN_PASSWORD=secrets.token_hex(24))
    env.pop("PYTHONPATH", None)
    with tempfile.TemporaryDirectory(prefix="broker-research-") as work:
        stage = Path(work)
        for folder in ("app", "tests", "migrations"):
            shutil.copytree(ROOT / folder, stage / folder, ignore=shutil.ignore_patterns("__pycache__"))
        data = stage / "app/data"
        for name, value in test_profile().items():
            path = data / (name + ".json")
            if path.parent != data or not path.is_file():
                raise ValueError("unknown test fixture")
            path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
        result = subprocess.run([sys.executable, "-B", "-m", "unittest", "discover", "-s", "tests", "-v"],
                                cwd=stage, env=env)
        return result.returncode


if __name__ == "__main__":
    sys.exit(main())
