"""主站 OpenAI 兼容接口。新配置整组生效，禁止跨服务混用凭据。"""
from dataclasses import dataclass, field, replace
import os
from urllib.parse import urlsplit


@dataclass(frozen=True)
class Route:
    base_url: str
    model: str
    api_key: str = field(repr=False)

    @property
    def chat_url(self):
        if not self.base_url or not self.model:
            raise ValueError("模型接口未配置")
        return self.base_url + "/chat/completions"

    def headers(self):
        return {"Authorization": "Bearer " + self.api_key} if self.api_key else {}


@dataclass(frozen=True)
class Routes:
    analysis: Route
    text: Route
    vision: Route
    unified: bool
    app_override: Route | None = None

    @property
    def features(self):
        return self.app_override if self.app_override is not None else self.text

    @property
    def verify_features(self):
        return self.unified or self.app_override is not None


def load_routes(env):
    shared = _shared_routes(env)
    fields = ("APP_FEATURE_BASE_URL", "APP_FEATURE_API_KEY", "APP_FEATURE_MODEL")
    if not any(k in env for k in fields):
        return shared
    override = _checked_text(*(env.get(k, "").strip() for k in fields))
    return replace(shared, app_override=override)


def _shared_routes(env):
    fields = ("LLM_BASE_URL", "LLM_API_KEY", "LLM_MODEL", "LLM_VISION_MODEL")
    if not any(k in env for k in fields):
        # 仅兼容尚未迁移的部署。新配置不完整或请求失败时不回退到旧服务。
        analysis = Route("https://api.deepseek.com", env.get("DEEPSEEK_MODEL", "deepseek-v4-flash"),
                         env.get("DEEPSEEK_API_KEY", ""))
        text = Route(env.get("LEGACY_TEXT_BASE_URL", "").rstrip("/"),
                     env.get("LEGACY_TEXT_MODEL", ""), env.get("LEGACY_TEXT_API_KEY", ""))
        return Routes(analysis, text, text, False)

    url, key, model, vision = (env.get(k, "").strip() for k in fields)
    text = _checked_text(url, key, model, vision)
    return Routes(text, text, replace(text, model=vision) if text.model else text, True)


def _checked_text(url, key, model, vision=""):
    url = url.rstrip("/")
    try:
        parsed = urlsplit(url)
        # 仅本机和已知 Docker 内网隧道可用 HTTP。远端供应商必须用 HTTPS。
        internal = parsed.hostname in {"localhost", "127.0.0.1", "::1", "model-gateway"}
        scheme_ok = parsed.scheme == "https" or (internal and parsed.scheme == "http")
        valid = (scheme_ok and parsed.hostname and parsed.port != 0
                 and parsed.username is None and not any(c in url for c in "?#\\")
                 and not parsed.path.endswith(("/chat/completions", "/models"))
                 and key and model and key.isascii()
                 and not any(c.isspace() or not c.isprintable() for c in url + key + model + vision))
    except ValueError:
        valid = False
    if not valid:
        # 配置错误只停用推理，登录、阅读以及已存的识图结果仍可用。
        return Route("", "", "")
    return Route(url, model, key)


routes = load_routes(os.environ)
