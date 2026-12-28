"""券商研究登录安全基元：bcrypt 密码哈希 + JWT 签发/解析。

Cookie 统一命名 briefdesk_token，httpOnly + SameSite=Lax，有效期 7 天。
"""
import os
from datetime import datetime, timedelta, timezone

import jwt
from passlib.context import CryptContext

# 所有部署均须明确提供签名密钥，禁止使用共享默认值。
JWT_SECRET = os.environ["JWT_SECRET"]
if len(JWT_SECRET.strip().encode()) < 32:
    raise RuntimeError("JWT_SECRET 至少需要 32 字节")
JWT_ALGORITHM = "HS256"
JWT_EXPIRE_DAYS = 7
AUTH_COOKIE_NAME = "briefdesk_token"
AUTH_COOKIE_MAX_AGE = JWT_EXPIRE_DAYS * 24 * 3600

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")


def hash_password(password: str) -> str:
    return pwd_context.hash(password)


def verify_password(password: str, password_hash: str) -> bool:
    if not password_hash:
        return False
    try:
        return pwd_context.verify(password, password_hash)
    except (ValueError, TypeError):
        # 历史脏哈希/格式错误按校验失败处理，不让登录接口抛 500
        return False


def create_access_token(user) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user.id),
        "username": user.username,
        "iat": now,
        "exp": now + timedelta(days=JWT_EXPIRE_DAYS),
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)


def decode_access_token(token: str):
    """返回 payload；token 缺失、签名错误、过期或格式异常均返回 None。"""
    if not token:
        return None
    try:
        return jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
    except jwt.PyJWTError:
        return None
