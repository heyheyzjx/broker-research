"""Local Compose acceptance check. Only submits a password to the loopback demo port."""
from http.cookiejar import CookieJar
import json
import os
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import build_opener, HTTPRedirectHandler, HTTPCookieProcessor, ProxyHandler, Request


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def main():
    cfg = dict(line.split("=", 1) for line in Path(".env").read_text().splitlines()
               if line and not line.startswith("#"))
    port = int(os.environ.get("WEB_PORT", cfg.get("WEB_PORT", "8090")))
    base = f"http://127.0.0.1:{port}/api/"
    client = build_opener(NoRedirect, ProxyHandler({}), HTTPCookieProcessor(CookieJar()))

    def request(path, body=None, status=200):
        data = json.dumps(body).encode() if body is not None else None
        req = Request(base + path, data=data, headers={"Content-Type": "application/json"})
        try:
            with client.open(req, timeout=15) as response:
                if response.status != status:
                    raise RuntimeError("Unexpected HTTP status")
                return json.load(response)
        except HTTPError as exc:
            if exc.code != status:
                raise RuntimeError(f"HTTP {exc.code} on {path}") from None

    status = request("health")
    if not all(status.get(k) == "ok" for k in ("api", "db", "redis")):
        raise RuntimeError("Demo services are not ready")
    request("broker/apps/catalog", status=401)
    request("auth/login", dict(username="admin", password=cfg["ADMIN_PASSWORD"]))
    if not request("auth/me")["user"]["is_admin"]:
        raise RuntimeError("Admin session unavailable")
    data = request("broker/apps/catalog?lite=true")
    if {a["app_key"] for a in data["apps"]} != {"app-demo-a", "app-demo-b"} or len(data["features"]) != 49:
        raise RuntimeError("Unexpected product catalog")
    request("auth/logout", {})
    request("auth/me", status=401)
    print("Demo health, access control, sign-in, 49 feature definitions and sign-out verified.")


if __name__ == "__main__":
    main()
