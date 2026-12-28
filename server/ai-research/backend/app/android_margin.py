"""只用已配对安卓版本的本期更新原句，识别明确披露的两融操作。"""
import re

from app.release_notes import current_notes

# Restrict each expression to one operation in one release entry. The surrounding
# release, ordinary account, Android description or another platform cannot supply context.
_BREAK = re.compile(r"[。；;！!\n]+|(?<=\s)(?=(?:\d{1,2}[.．、](?!\d)|【|[-•>]))")
_CONTEXT = r"(?:融资融券|两融|信用(?:账户|交易|委托|持仓|业务|账户交易))"
_CHANGE = re.compile(
    r"新增|增加|优化|升级|推出|上线|焕新|改版|支持|上新|增强|开通|提升|可(?:查阅|查询|查看|设置|办理)")
_BLOCK = re.compile(
    r"不(?:会|予|适配|具备|可|能|再|支持|提供|适用|涉及|属于|含|开放|受理|允许)|未(?:能|开|上线|提供|实现|支持|启用|覆盖)"
    r"|非信用|非两融|移除|尚无|暂停|停用|关闭|下线|取消|撤回|无法|终止|停办|仅限|模拟|仿真|灰度|试点"
    r"|暂缓|暂无|暂不|暂未|未能|未曾|待上线|待发布|尚未|并未|不具备|未新增|未增加|不新增|未优化|未推出|未发布|未开放|不开放|停止|敬候|测试中|尚待|内测|将|敬请|计划|拟|预告|预期|预计|有望|建议|是否|能否|未来|即日停止|期权|期货|信用卡|信用债|投融资")
_DESC = re.compile(
    r"应用介绍|产品简介|软件简介|应用简介|是一款|为综合性|[证股]券.{0,12}为您提供.{0,30}服务|"
    r"由.{1,30}(?:开发|打造)的|^Hi[，,]|(?:客服电话|客服热线|联系我们)[:：]|https?://", re.I)

# A label deliberately describes only the operation evidenced by the same quote.
# A high-level change such as “两融业务优化” is not a match.
_RULES = (
    ("credit", "申请浮动授信额度", r"(?:两融|信用交易).{0,9}浮动授信额度申请"),
    ("credit", "申请或调整信用额度", _CONTEXT+r"[^，,。；;、]{0,7}(?:授信额度申请|信用额度调整|调额申请)"),
    ("calculator", "测算信用转账可取金额", r"信用转账[^，,。；;、]{0,6}可取金额(?:试算|测算)"),
    ("calculator", "试算维保比例与融资担保差额", r"两融.{0,22}维保比精算仪.{0,15}融资担保算差额"),
    ("calculator", "两融交易试算", r"(?:两融计算器|信用交易试算|两融试算|融资买入试算)"),
    ("smart", "两融条件单支持止盈止损、反弹买入和开板卖出", r"止盈止损、反弹买入、开板卖出等两融条件单"),
    ("smart", "两融回落卖出智能订单", r"两融回落卖出智能订单"),
    ("smart", "信用智能委托", r"(?:两融|融资融券|信用(?:账户|交易)?)智能(?:订单|委托)"),
    ("smart", "信用条件单", r"(?:两融|信用|信用账户|信用交易|融资融券)(?:新增|支持)?(?:智能|网格)?条件单"),
    ("entry", "信用账户快捷撤单", _CONTEXT+r"(?:新增|支持)?(?:一键|批量)撤单"),
    ("entry", "设置默认市价委托和价格、数量调整幅度", r"信用交易委托.{0,10}默认市价委托.{0,14}价格/数量加减幅度"),
    ("entry", "调整信用委托参数", _CONTEXT+r"[^，,。；;、]{0,8}(?:默认市价委托|委托数量步长|买卖参数设置|设置下单仓位)"),
    ("fills", "查询信用成交记录", _CONTEXT+r"[^，,。；;、]{0,8}(?:历史|当日)?成交(?:明细|汇总)?查询"),
    ("bank", "查询信用银证转账流水", r"信用银证转账[^，,。；;、]{0,6}流水"),
    ("subscription", "信用账户新股申购", _CONTEXT+r"(?:新增|支持)?(?:预约打新|新股申购|预约申购新股)"),
    ("conversion", "信用账户转股回售", _CONTEXT+r"(?:新增|支持)?(?:可转债)?转股[、和与]?回售"),
    ("beijing", "北交所两融交易", r"北交所(?:两融|融资融券)交易|融资融券(?:新增|支持)北交所委托"),
    ("after_hours", "信用账户盘后委托", _CONTEXT+r"(?:新增|支持)?(?:科创板|创业板)?盘后(?:定价|委托)"),
    ("block", "信用大宗交易", r"(?:信用|融资融券|两融)(?:账户)?(?:新增|支持)?大宗交易"),
    ("special", "专项融资融券", r"专项(?:两融|融资融券|融资买入|融券卖出)"),
    ("coupon", "信用利息券", r"信用(?:交易|账户)?(?:新增|支持)?利息券"),
    ("vote", "信用账户网络投票", r"(?:信用(?:交易|账户)?|融资融券)(?:新增|支持)?网络投票(?!公告)"),
    ("suitability", "两融交易适当性校验", _CONTEXT+r"(?:新增|支持|增加)?适当性(?:匹配|校验)"),
    ("service", "两融交易常用菜单一键直达", r"两融交易页面焕新.{0,18}常用菜单一键直达"),
    ("service", "两融专区入口", r"(?:两融专区|两融独立登录入口|信用交易专区)"),
    ("positions", "在自选股中查看信用持仓", r"自选股持仓支持信用账户"),
    ("positions", "查看信用持仓信息", r"两融交易持仓增加展示内容|信用持仓[^，,。；;、]{0,6}(?:成本价|盈亏|持仓天数)"),
    ("rate", "查询两融净佣金", r"两融净佣金查询"),
    ("rate", "查询两融偿还息费", r"两融偿还息费查询"),
    ("rate", "查看融资利率", r"融资利率查询|融资合约详情.{0,6}利率"),
    ("collateral", "批量划转担保品", r"担保品(?:新增|支持)?批量划转|批量划转担保品"),
    ("collateral", "担保品划转", r"担保品划转|划转担保品"),
    ("risk", "查看信用账户集中度", r"信用集中度查询|信用持仓(?:增加|显示|展示)集中度"),
    ("contract", "查询两融资产负债", r"两融资产负债查询|信用资产负债查询"),
    ("contract", "批量展期两融合约", _CONTEXT+r"[^，,。；;、]{0,8}(?:合约批量展期|批量合约展期)"),
    ("contract", "办理两融合约展期", _CONTEXT+r"(?:新增|支持)?合约展期(?:申请|办理|功能)"),
    ("repay", "现金还款支持批量处理合约", r"两融现金还款支持批量合约操作"),
    ("repay", "长辈模式支持现金还款、现券还券", r"两融仓单查询、现金还款、现券还券.{0,12}适配长辈模式"),
    ("repay", "卖券还款", r"卖券还款"),
    ("repay", "买券还券", r"买券还券"),
    ("repay", "按指定融资合约还款", r"(?:两融|融资融券)(?:新增|支持)?指定合约还款"),
    ("transfer", "多维筛选可融券标的", r"可融券查询增加多维度筛选"),
    ("transfer", "预约融券", r"预约融券"),
    ("transfer", "查询融券券源", r"融券券源查询"),
    ("analysis", "两融账户分析", r"两融账户分析|信用账户分析|信用投资账单"),
    ("notify", "两融合约到期提醒", r"两融(?:合约到期提醒|偿还息费查询、到期合约提醒)"),
)
RULES = tuple(("margin_" + key, label, re.compile(pattern)) for key, label, pattern in _RULES)


def version_text(value):
    """个别商店把软件介绍填在新版特性里，遇到这类材料只保留版本号。"""
    if (not isinstance(value, str) or len(value) > 16000 or "\ufffd" in value or
            not all(c.isprintable() for c in value) or _DESC.search(value)):
        return ""
    return " ".join(value.split())


def disclosures(notes, version):
    """返回一版内每个功能的摘要与连续原句。未命中只表示材料不足。"""
    current = current_notes(version_text(notes), version)
    current = re.split(r"下(?:一|个)版本|下期预告|暂未上线|尚未上线|即将(?:推出|上线)|计划新增|后续(?:版本|更新)|敬请期待|功能预告|历史版本|上版回顾", current, 1)[0]
    matches = {}
    # A heading can qualify an entire list, even if a store has flattened the line breaks.
    if re.search(r"(?:模拟(?:盘|交易|账户)?|不支持|尚未开放|暂不支持|仅供测试|内测|预告)[：:]\s*", current):
        return []
    for part in _BREAK.split(current):
        quote = part.strip()
        if "？" in quote or "?" in quote or not 5 <= len(quote) <= 180 or not _CHANGE.search(quote) or _BLOCK.search(quote):
            continue
        if "普通" in quote and "自选股持仓支持信用账户" not in quote:
            continue
        for key, label, rule in RULES:
            if key not in matches and rule.search(quote):
                matches[key] = (label, quote)
    return [(key, *detail) for key, detail in matches.items()]
