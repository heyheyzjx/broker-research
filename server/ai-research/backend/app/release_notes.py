"""保留发布原文，切分可归入某一版本的说明。仅依赖标准库，供离线核查共用。"""
from collections import OrderedDict
from hashlib import sha256
import re
from sys import getsizeof
from threading import Lock

_HISTORY = re.compile(r"近期更新|往期更新|历史更新|以往版本|往期版本")
_VERSION = re.compile(r"\b[vV](\d+(?:\.\d+){1,6})(?![.\d])", re.ASCII)


def _other_heading(text, markers, version):
    """仅把明确的版本标题当作归期。兼容系统、功能自身版本不代表应用发版。"""
    if not version or not markers or len({m[1] for m in markers}) != 1:
        return False
    marker = markers[0]
    if marker[1] == re.sub(r"^[vV]", "", str(version).strip()):
        return False
    prefix = text[:marker.start()].strip()
    return (not prefix or prefix in ("【", "「", "[", "版本", "本次更新", "版本号：")
            or bool(re.fullmatch(r"[【「\[][^】」\]，,。；;]{1,18}", prefix) and
                    not re.search(r"支持|适配|兼容|系统|工具|算法|插件|策略|引擎|模型|iOS|Android", prefix, re.I)))


def mixed(notes, version=None):
    if not notes:
        return False
    markers = list(_VERSION.finditer(notes))
    return bool(_HISTORY.search(notes) or len({m[1] for m in markers}) > 1
                or _other_heading(notes, markers, version))


def current_notes(notes, version):
    """无明确归期的回顾段落留在原文。多版合写只取唯一匹配的版本段。"""
    raw = notes or ""
    if not raw:
        return ""
    text = _HISTORY.split(raw, maxsplit=1)[0]
    markers = list(_VERSION.finditer(text))
    if _other_heading(text, markers, version):
        return ""
    if len({m[1] for m in markers}) > 1:
        target = re.sub(r"^[vV]", "", (version or "").strip())
        matches = [i for i, m in enumerate(markers) if m[1] == target]
        if len(matches) != 1:
            return ""
        index = matches[0]
        end = markers[index+1].start() if index+1 < len(markers) else len(text)
        return text[markers[index].end():end].strip(" \t\r\n：:【】[]")
    return text if text == raw else text.rstrip(" \t\r\n【[")


def news_summary(title, summary, source):
    """资讯可能也收到了商店的多期更新。只在版本来源上限定摘要的证据范围。"""
    name = source.get("name") if isinstance(source, dict) else source
    if not isinstance(name, str) or "APP更新" not in name.upper():
        return summary or ""
    versions = {m[1] for m in _VERSION.finditer(title or "")}
    if len(versions) > 1:
        return ""
    return current_notes(summary, next(iter(versions), None))


class NoteCache:
    """按归期所需的输入共用指纹，分别保存交易终端、同业对读的不可变规则结果。

    只缓存原句和静态分类键。发行方、时间、用户权限和核验状态由调用方实时检查。
    记录数与原句开销分别限制，解析期间不持锁。
    """
    FEATURES, PRACTICES = 0, 1
    # None 表示尚未运行，() 表示已运行且无匹配。绝大多数更新复用以下三个值。
    _EMPTY = (((), None), (None, ()))
    _BOTH_EMPTY = ((), ())

    def __init__(self, limit=4608, quote_budget=768 * 1024):
        self.limit = limit
        self.quote_budget = quote_budget
        self._lock = Lock()
        self._values = OrderedDict()
        self._bytes = self._overflow = 0

    @staticmethod
    def _size(result):
        if not result:
            return 0
        return getsizeof(result) + sum(getsizeof(pair) + getsizeof(pair[0]) + getsizeof(pair[1])
                                       for pair in result)

    def clear(self):
        with self._lock:
            self._values.clear()
            self._bytes = self._overflow = 0

    def read(self, slot, parse, notes, version):
        if not notes:
            return ()
        if len(notes) > 1200 or len(version or "") > 120:
            return parse(notes, version)
        # 没有 v/V 标记时版本号不参与规则，允许相同原文复用。遇到标记按原始版本分开。
        tag = (version or "") if "v" in notes or "V" in notes else ""
        key = sha256(f"{len(tag)}:{tag}{notes}".encode()).digest()
        with self._lock:
            row = self._values.get(key)
            if row is not None and row[slot] is not None:
                self._values.move_to_end(key)
                return row[slot]
        result = parse(notes, version)
        size = self._size(result)
        if size > self.quote_budget:
            return result
        with self._lock:
            row = self._values.get(key, (None, None))
            if row[slot] is not None:
                return row[slot]
            # 台账顺序遍历超过容量时，避免下一轮逐条挤掉即将访问的结果。
            # 溢出后每 16 个新输入只替换一次。其余仍返回本次完整解析结果。
            if key not in self._values and (len(self._values) >= self.limit or self._bytes + size > self.quote_budget):
                self._overflow = (self._overflow + 1) % 16
                if self._overflow:
                    return result
            other = row[1 - slot]
            if not result and not other:
                merged = self._EMPTY[slot] if other is None else self._BOTH_EMPTY
            else:
                merged = (result, other) if slot == 0 else (other, result)
            self._values[key] = merged
            self._bytes += size
            self._values.move_to_end(key)
            while len(self._values) > self.limit or self._bytes > self.quote_budget:
                _, evicted = self._values.popitem(last=False)
                self._bytes -= sum(self._size(value) for value in evicted)
        return result


NOTE_CACHE = NoteCache()
