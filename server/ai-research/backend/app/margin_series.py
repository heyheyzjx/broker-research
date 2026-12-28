"""公开专题和离线核查使用相同的期号规则。"""
import re
import unicodedata

DIGITS = "零一二三四五六七八九"


def chinese(n):
    if n < 10:
        return DIGITS[n]
    if n < 100:
        return (DIGITS[n//10] if n >= 20 else "") + "十" + (DIGITS[n%10] if n%10 else "")
    return DIGITS[n//100] + "百" + ("零" if 0 < n%100 < 10 else "") + (
        ("一" if 10 <= n%100 < 20 else "") + chinese(n%100) if n%100 else "")


NUMBERS = {chinese(i): i for i in range(1, 1000)}
DEFAULT_SERIES = "两融业务百问百答"
BUSINESS = r"融资融券|两融|证券金融|信用业务|信用交易|信用账户"
# “证券金融科技”“证券金融世界”并非证券金融业务专号。
SPECIALIST = re.compile(rf"(?:{BUSINESS})(?:部|业务部|专区)?$")
APP = re.compile(r"(?<![A-Za-z])(?:APP|手机交易客户端|手机客户端|手机炒股软件)[·:|丨—-]*"
                 r"(?:功能(?:使用指南|操作指南|小课堂|微课堂|课堂|介绍|详解|解读|攻略|系列|指南|技巧|教程|速递|上新|推荐|篇)?|"
                 r"操作指南|使用指南|操作技巧|使用技巧|使用教程|小课堂|新功能(?:介绍|速递|体验)?)(?:系列)?", re.I)
MARGIN = "融资融券"
APP_FEATURE = "APP 功能"


def category(column):
    return APP_FEATURE if APP.search(column) else MARGIN

COLUMN = (r"百问(?:百答)?|业务知识|小课堂|微课堂|大讲堂|小讲堂|讲堂|课堂|知识问答|业务问答|"
          r"常见问答|问答|小知识|知识小百科|小百科|百科|一问一答|实务指南|操作指南")
SEPARATOR = r"[·:|丨—-]*"
EXPLICIT = re.compile(rf"({BUSINESS})(?:业务)?{SEPARATOR}({COLUMN})")
# 专业号的栏目可能省略业务前缀。仅接受标题起始处，防止把“基金课堂”等误归入两融。
SHORT = re.compile(rf"^[【(\[]?({COLUMN})")
NUMBER = r"([0-9]{1,3}|[零一二三四五六七八九十百]+)"
UNIT = r"[期问篇讲项集]"
AFTER = re.compile(rf"^[】)\]]?{SEPARATOR}[（(【\[]?(?:第|[Vv][Oo][Ll]\.?|[Nn][Oo]\.?)?{NUMBER}"
                   rf"(?![0-9零一二三四五六七八九十百年月日%]|\.[0-9])(?:{UNIT}|(?=[]】)·:|丨、。.—-]|$))")
BEFORE = re.compile(rf"第{NUMBER}{UNIT}{SEPARATOR}$")


def compact(text):
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", text or ""))


def identify(title, source=""):
    """返回栏目与期号。只有明确的业务前缀或专业信源可提供业务归属。"""
    text = compact(title)
    # 只依据与期号相邻的栏目名分类，避免副标题中的另一类业务词抢占归属。
    candidates = []
    for app in APP.finditer(text):
        candidates.append((app, re.sub("app", "APP", app[0], flags=re.I)))
    for anchor in EXPLICIT.finditer(text):
        business, column = anchor.groups()
        if business in ("融资融券", "两融"):
            business = "两融"
            if column.startswith("百问"):
                business, column = "两融业务", "百问百答"
        candidates.append((anchor, business + column))
    short = SHORT.match(text)
    if short and SPECIALIST.search(compact(source)):
        candidates.append((short, short[1]))
    found = set()
    for anchor, label in candidates:
        number = adjacent_number(text, anchor)
        if number:
            found.add((label, number))
    return found.pop() if len(found) == 1 else None


def adjacent_number(text, anchor):
    before = BEFORE.search(text[:anchor.start()])
    after = AFTER.match(text[anchor.end():])
    if bool(before) == bool(after):
        return None
    token = (after or before)[1]
    number = int(token) if token.isdecimal() else NUMBERS.get(token)
    return number


def issue(title):
    """兼容原有两融百问百答单栏目核查。"""
    result = identify(title)
    return result[1] if result and result[0] == DEFAULT_SERIES else None


# 仅索引标题和公开摘要里的业务词。不同年度、客户类型和账户条件不能直接等同。
TOPICS = {
    "开户与准入": r"开户|开通条件|准入门槛|适当性|征信材料",
    "授信与额度": r"授信|信用额度|融资额度|融券额度|调额|额度调整",
    "担保品划转": r"担保(?:品|物|证券)[^。]{0,8}(?:划转|转入|转出)|(?:划转|转入|转出)[^。]{0,8}担保[品物]",
    "折算率": r"折算率|折算比例",
    "保证金比例": r"保证金比例|保证金比率",
    "维持担保比例": r"维持担保比例|维保比",
    "持仓集中度": r"集中度|持仓上限",
    "合约展期": r"(?<!发)展期|合约续期|合约延期",
    "还款与还券": r"还款|还券|偿还负债|偿还融资",
    "利率与费用": r"融资利率|融资利息|融券费率|融券费用|计息规则|息费",
    "追保与平仓": r"追加担保|追保|强制平仓|强平|平仓线|预警线",
}


APP_TOPICS = {
    "条件单与止盈止损": r"条件单|止盈|止损",
    "网格与算法交易": r"网格交易|网格单|算法交易|智能拆单",
    "行情与自选": r"行情|自选|盯盘|股价提醒",
    "智能助手": r"AI助手|智能助手|AI问答|智能问答|AI诊股",
    "下单与撤单": r"下单|撤单|委托交易",
    "资金与转账": r"银证转账|资金划转|可取金额",
}


def topics(title, summary, column=""):
    text = compact(title) + "。" + compact(summary)
    rules = {**TOPICS, **APP_TOPICS} if category(column) == APP_FEATURE else TOPICS
    return [name for name, pattern in rules.items() if re.search(pattern, text, re.I)]


def broker_name(source):
    """仅接受可从来源本身直接读出的券商名称。未识别的来源仍可阅读。"""
    name = re.sub(rf"[·|丨-]?(?:{BUSINESS}|信用学堂|金融科技)(?:部|业务部|专区)?$", "", compact(source))
    if re.fullmatch(r"[\u4e00-\u9fff]{2,8}证券", name) and name.count("证券") == 1:
        return name
    return None
