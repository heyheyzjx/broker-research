from sqlalchemy import LargeBinary, Column, Integer, String, Float, Date, DateTime, Text, JSON, ForeignKey, UniqueConstraint, CheckConstraint, Boolean
from sqlalchemy.ext.declarative import declarative_base
from datetime import datetime

Base = declarative_base()


# ── 已归档（2026-11 券商研究改建下线，数据已备份），保留定义以便恢复 ──
class GraphNode(Base):
    """产业图谱节点：层级 / 环节 / 企业 / 技术"""
    __tablename__ = "graph_nodes"

    id = Column(String(64), primary_key=True)
    name = Column(String(200), index=True)
    name_en = Column(String(200))
    node_type = Column(String(20), index=True)      # 层级/环节/企业/技术
    layer = Column(String(20), index=True)          # 基础层/技术层/应用层/支撑层
    sub_segment = Column(String(50))                # 所属子环节（企业节点用）
    parent_id = Column(String(64), index=True)      # 父节点（环节→层级，企业→环节）

    # 多图谱框架（三期）：所属大类图谱 + 图谱内排序
    graph_id = Column(String(20), index=True)       # tech/mfg/cons/cyc/fin（存量 AI 图谱归 tech）
    sort_order = Column(Integer)                    # 层级 0-3；环节按数组序号；企业按父环节*100+序号

    # 企业节点专用
    ticker = Column(String(20), index=True)
    market = Column(String(10))                     # A股/美股/ETF
    priority = Column(String(5))                    # P0/P1/P2
    core_logic = Column(Text)                       # 核心逻辑

    # 环节节点的多维属性（对应需求文档的 tech_principle/competition/value_chain/trends）
    attributes = Column(JSON)

    invest_rating = Column(String(10))              # 看好/中性/谨慎
    manual_edited = Column(Integer, default=0)      # 1=人工编辑过，月度复审跳过
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    def to_dict(self, full=False):
        d = {
            "id": self.id,
            "name": self.name,
            "name_en": self.name_en,
            "node_type": self.node_type,
            "layer": self.layer,
            "sub_segment": self.sub_segment,
            "parent_id": self.parent_id,
            "graph_id": self.graph_id,
            "sort_order": self.sort_order,
            "ticker": self.ticker,
            "market": self.market,
            "priority": self.priority,
            "core_logic": self.core_logic,
            "invest_rating": self.invest_rating,
            "manual_edited": self.manual_edited,
        }
        if full:
            d["attributes"] = self.attributes
            d["updated_at"] = self.updated_at.isoformat() if self.updated_at else None
        return d


class GraphEdge(Base):
    """产业图谱边：contains（层级包含）/ supplies（供给下游）"""
    __tablename__ = "graph_edges"

    id = Column(Integer, primary_key=True, index=True)
    source_id = Column(String(64), index=True)
    target_id = Column(String(64), index=True)
    edge_type = Column(String(20))                  # contains / supplies
    label = Column(String(100))
    strength = Column(String(10))                   # 核心/重要/一般

    def to_dict(self):
        return {
            "id": self.id,
            "source": self.source_id,
            "target": self.target_id,
            "edge_type": self.edge_type,
            "label": self.label,
            "strength": self.strength,
        }


class IndustryGraph(Base):
    """大类行业图谱（三期多图谱框架）：tech 大科技 / mfg 大制造 / cons 大消费 / cyc 大周期 / fin 大金融。
    graph_nodes.graph_id 关联本表 id；status 启用/建设中 控制前端入口。"""
    __tablename__ = "industry_graphs"

    id = Column(String(20), primary_key=True)       # tech/mfg/cons/cyc/fin
    name = Column(String(50))                       # 大科技/大制造/...
    desc = Column(String(300))                      # 覆盖范围一句话说明
    sw_industries = Column(JSON)                    # 覆盖的申万一级行业名 list
    status = Column(String(10), default="建设中")     # 启用/建设中
    sort_order = Column(Integer, default=0)
    created_at = Column(DateTime, default=datetime.utcnow)

    def to_dict(self):
        return {
            "id": self.id,
            "name": self.name,
            "desc": self.desc,
            "sw_industries": self.sw_industries or [],
            "status": self.status,
            "sort_order": self.sort_order,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }


class InfoItem(Base):
    """采集到的信息条目 + AI评分结果"""
    __tablename__ = "info_items"

    id = Column(Integer, primary_key=True, index=True)
    source = Column(String(50), index=True)
    title = Column(Text)
    url = Column(Text)
    summary = Column(Text)
    raw_text = Column(Text)
    fingerprint = Column(String(64), unique=True, index=True)

    category = Column(String(50))
    # 券商动态双维分类：业务域 × 应用方向
    business_domain = Column(String(20), index=True)  # wealth 财富管理 / margin 融资融券 / other 其他
    direction = Column(String(20), index=True)        # client 对客服务 / internal 对内赋能 / other 其他
    # 机构维度：采集时从 sources 带出，避免存档检索时反复关联信源表
    org = Column(String(100), index=True)
    org_group = Column(String(20), index=True)
    # 预筛输出的技术主题（大模型/智能投顾/券源匹配等，0-3 个）
    tech_tags = Column(JSON)
    pre_screen_reason = Column(Text)

    score_json = Column(JSON)
    tech_impact = Column(Float)
    business_impact = Column(Float)
    competition_impact = Column(Float)
    policy_impact = Column(Float)
    sentiment_impact = Column(Float)
    overall_score = Column(Float, index=True)
    investment_signal = Column(String(20), index=True)
    score_logic = Column(Text)
    related_tickers = Column(JSON)
    confidence = Column(String(10))

    collected_at = Column(DateTime, default=datetime.utcnow)
    published_at = Column(DateTime)

    # 信源分级与精选（参考 AIHOT 机制）
    source_tier = Column(String(5))                     # T1/T1.5/T2/T3
    tier_weight = Column(Float, default=1.0)            # 信源权重系数
    weighted_score = Column(Float, index=True)          # 综合评分 × 权重
    is_featured = Column(Integer, default=0, index=True)  # 1=精选

    # 可信度（Howard Bloom 四步法：信源基准 − 陷阱扣分 + 聚类交叉验证加分）
    credibility = Column(Float)                         # 0-100
    credibility_detail = Column(JSON)                   # {base, penalties:[{rule,words,points}], cross_bonus}
    # 历史遗留字段：2026-11 起预筛拒绝不再落库；仅存量数据可能出现“预筛拒绝”
    status = Column(String(10), default="正常", index=True)   # 正常/预筛拒绝（历史）
    reject_reason = Column(String(200))

    # 人工反馈闭环
    user_feedback = Column(String(10))                  # 赞同/反对
    is_favorite = Column(Integer, default=0, index=True)
    user_note = Column(Text)

    def to_dict(self):
        return {
            "id": self.id,
            "source": self.source,
            "source_tier": self.source_tier,
            "title": self.title,
            "url": self.url,
            "summary": self.summary,
            "category": self.category,
            "business_domain": self.business_domain,
            "direction": self.direction,
            "org": self.org,
            "org_group": self.org_group,
            "tech_tags": self.tech_tags or [],
            "score_json": self.score_json,
            "tech_impact": self.tech_impact,
            "business_impact": self.business_impact,
            "competition_impact": self.competition_impact,
            "policy_impact": self.policy_impact,
            "sentiment_impact": self.sentiment_impact,
            "overall_score": self.overall_score,
            "weighted_score": self.weighted_score,
            "is_featured": self.is_featured,
            "credibility": self.credibility,
            "credibility_detail": self.credibility_detail,
            "status": self.status,
            "reject_reason": self.reject_reason,
            "investment_signal": self.investment_signal,
            "score_logic": self.score_logic,
            "related_tickers": self.related_tickers,
            "confidence": self.confidence,
            "user_feedback": self.user_feedback,
            "is_favorite": self.is_favorite,
            "user_note": self.user_note,
            "collected_at": self.collected_at.isoformat() if self.collected_at else None,
            "published_at": self.published_at.isoformat() if self.published_at else None,
        }


# ── 已归档（2026-11 券商研究改建下线，数据已备份），保留定义以便恢复 ──
class Person(Base):
    """人物库：产业界/投资界/学术界关键人物与机构信息源"""
    __tablename__ = "people"

    id = Column(String(20), primary_key=True)           # p-XXX
    name = Column(String(100), index=True)              # 姓名（或机构名）
    name_en = Column(String(100))                       # 英文名
    org = Column(String(200), index=True)               # 所属机构
    org_type = Column(String(20))                       # 企业/券商/基金/高校/研究机构/自媒体
    title = Column(String(100))                         # 职位
    category = Column(String(20), index=True)           # 产业界/投资界/学术界
    sub_category = Column(String(50))                   # 企业高管/技术专家/卖方分析师/基金经理/顶级学者等
    influence = Column(String(10))                      # 高/中/低
    tracking_status = Column(String(20), index=True)    # 重点跟踪/常规跟踪/暂停跟踪
    priority = Column(String(5), index=True)            # P0/P1/P2/P3
    social_accounts = Column(JSON)                      # 社交账号 {"twitter": "@xxx"}
    specialties = Column(JSON)                          # 专业领域数组
    related_tickers = Column(JSON)                      # 关联标的数据
    remark = Column(Text)                               # 备注（信息渠道等）

    # 观点统计（由 Opinion 回写或默认 0）
    opinion_count = Column(Integer, default=0)          # 总观点数
    bullish_count = Column(Integer, default=0)          # 看多数
    bearish_count = Column(Integer, default=0)          # 看空数
    accuracy = Column(Float, default=0.0)               # 观点准确率

    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    def to_dict(self):
        return {
            "id": self.id,
            "name": self.name,
            "name_en": self.name_en,
            "org": self.org,
            "org_type": self.org_type,
            "title": self.title,
            "category": self.category,
            "sub_category": self.sub_category,
            "influence": self.influence,
            "tracking_status": self.tracking_status,
            "priority": self.priority,
            "social_accounts": self.social_accounts,
            "specialties": self.specialties,
            "related_tickers": self.related_tickers,
            "remark": self.remark,
            "opinion_count": self.opinion_count or 0,
            "bullish_count": self.bullish_count or 0,
            "bearish_count": self.bearish_count or 0,
            "accuracy": self.accuracy or 0.0,
            "updated_at": self.updated_at.isoformat() if self.updated_at else None,
        }


class Opinion(Base):
    """人物观点：跟踪对象的公开观点/判断，支持事后验证"""
    __tablename__ = "opinions"

    id = Column(String(40), primary_key=True)           # o-XXX
    person_id = Column(String(20), ForeignKey("people.id"), index=True)
    title = Column(Text)                                # 观点标题
    summary = Column(Text)                              # 摘要
    url = Column(Text)                                  # 原文链接
    published_at = Column(DateTime, index=True)         # 发布时间
    opinion_type = Column(String(20))                   # 行业观点/公司观点/宏观观点/技术判断/市场判断
    direction = Column(String(10), index=True)          # 看多/看空/中性
    related_tickers = Column(JSON)                      # 涉及标的
    related_segments = Column(JSON)                     # 涉及产业环节
    verify_status = Column(String(10), default="待验证")  # 已验证/待验证/无法验证
    verify_result = Column(String(10))                  # 准确/部分准确/错误（可空）
    source = Column(String(20), default="手动录入")       # 手动录入/采集

    created_at = Column(DateTime, default=datetime.utcnow)

    def to_dict(self):
        return {
            "id": self.id,
            "person_id": self.person_id,
            "title": self.title,
            "summary": self.summary,
            "url": self.url,
            "published_at": self.published_at.isoformat() if self.published_at else None,
            "opinion_type": self.opinion_type,
            "direction": self.direction,
            "related_tickers": self.related_tickers,
            "related_segments": self.related_segments,
            "verify_status": self.verify_status,
            "verify_result": self.verify_result,
            "source": self.source,
        }


# ── 已归档（2026-11 券商研究改建下线，数据已备份），保留定义以便恢复 ──
class TickerScore(Base):
    """标的六维度评分：产业信息 → 标的映射 → 投资信号 推导闭环"""
    __tablename__ = "ticker_scores"

    ticker = Column(String(20), primary_key=True)
    name = Column(String(100), index=True)
    market = Column(String(10), index=True)             # A股/美股
    priority = Column(String(5))                        # P0/P1/P2
    segment = Column(String(50))                        # 所属环节 seg-id

    # 六维度（1-5分）
    industry_boom = Column(Float)                       # 产业景气度 20%
    tech_strength = Column(Float)                       # 技术竞争力 20%
    earnings_certainty = Column(Float)                  # 业绩确定性 20%
    valuation = Column(Float)                           # 估值合理性 15%
    catalyst_density = Column(Float)                    # 催化剂密度 15%
    risk_control = Column(Float)                        # 风险可控度 10%

    overall_score = Column(Float, index=True)           # 加权综合分
    investment_signal = Column(String(20), index=True)  # 强烈推荐/推荐/.../强烈回避
    score_logic = Column(Text)                          # 评分逻辑
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    # 六维度权重（综合分 = Σ 维度分 × 权重）
    WEIGHTS = {
        "industry_boom": 0.20, "tech_strength": 0.20, "earnings_certainty": 0.20,
        "valuation": 0.15, "catalyst_density": 0.15, "risk_control": 0.10,
    }

    def to_dict(self):
        return {
            "ticker": self.ticker,
            "name": self.name,
            "market": self.market,
            "priority": self.priority,
            "segment": self.segment,
            "industry_boom": self.industry_boom,
            "tech_strength": self.tech_strength,
            "earnings_certainty": self.earnings_certainty,
            "valuation": self.valuation,
            "catalyst_density": self.catalyst_density,
            "risk_control": self.risk_control,
            "overall_score": self.overall_score,
            "investment_signal": self.investment_signal,
            "score_logic": self.score_logic,
            "updated_at": self.updated_at.isoformat() if self.updated_at else None,
        }


class Signal(Base):
    """投资信号流：规则引擎命中 / 评分产出"""
    __tablename__ = "signals"

    id = Column(Integer, primary_key=True, index=True)
    source_type = Column(String(10), index=True)        # rule规则 / score评分
    ticker = Column(String(20), index=True)
    ticker_name = Column(String(100))
    signal = Column(String(20), index=True)             # 看多/看空/中性 或 信号等级
    score = Column(Float)                               # 关联评分（可空）
    logic = Column(Text)                                # 信号逻辑说明
    info_id = Column(Integer, index=True)               # 关联 InfoItem.id（可空）
    created_at = Column(DateTime, default=datetime.utcnow, index=True)

    def to_dict(self):
        return {
            "id": self.id,
            "source_type": self.source_type,
            "ticker": self.ticker,
            "ticker_name": self.ticker_name,
            "signal": self.signal,
            "score": self.score,
            "logic": self.logic,
            "info_id": self.info_id,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }


class Report(Base):
    """模块五·报告输出：产业晨报 / 产业周报 / 事件快评（Markdown 正文 + 数据快照）"""
    __tablename__ = "reports"

    id = Column(Integer, primary_key=True, index=True)
    report_type = Column(String(10), index=True)        # 晨报/周报/快评
    title = Column(String(200))
    period = Column(String(20), index=True)             # 2026-07-18 / 2026-W29
    content_markdown = Column(Text)                     # 完整 Markdown 正文
    data_snapshot = Column(JSON)                        # 生成时的统计数据快照
    created_at = Column(DateTime, default=datetime.utcnow, index=True)

    def to_dict(self, full=False):
        d = {
            "id": self.id,
            "report_type": self.report_type,
            "title": self.title,
            "period": self.period,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }
        if full:
            d["content_markdown"] = self.content_markdown
            d["data_snapshot"] = self.data_snapshot
        return d


class TickerScoreHistory(Base):
    """标的评分历史快照：每次评分任务落一条，用于评分走势折线图"""
    __tablename__ = "ticker_score_history"

    id = Column(Integer, primary_key=True, index=True)
    ticker = Column(String(20), index=True)

    industry_boom = Column(Float)
    tech_strength = Column(Float)
    earnings_certainty = Column(Float)
    valuation = Column(Float)
    catalyst_density = Column(Float)
    risk_control = Column(Float)

    overall_score = Column(Float, index=True)
    investment_signal = Column(String(20))
    created_at = Column(DateTime, default=datetime.utcnow, index=True)

    def to_dict(self):
        return {
            "ticker": self.ticker,
            "industry_boom": self.industry_boom,
            "tech_strength": self.tech_strength,
            "earnings_certainty": self.earnings_certainty,
            "valuation": self.valuation,
            "catalyst_density": self.catalyst_density,
            "risk_control": self.risk_control,
            "overall_score": self.overall_score,
            "investment_signal": self.investment_signal,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }


class ScoreChange(Base):
    """评分变化归因：每次评分记录 prev→new、方向与周期内催化剂"""
    __tablename__ = "score_changes"

    id = Column(Integer, primary_key=True, index=True)
    ticker = Column(String(20), index=True)
    ticker_name = Column(String(100))
    prev_score = Column(Float)                      # 首次评分为 None
    new_score = Column(Float)
    delta = Column(Float)                           # 首次评分为 None
    direction = Column(String(10), index=True)      # 提高/降低/不变/首次
    catalysts = Column(JSON)                        # [{type:信号/信息, title, signal?}]
    score_logic = Column(Text)
    created_at = Column(DateTime, default=datetime.utcnow, index=True)

    def to_dict(self):
        return {
            "id": self.id,
            "ticker": self.ticker,
            "ticker_name": self.ticker_name,
            "prev_score": self.prev_score,
            "new_score": self.new_score,
            "delta": self.delta,
            "direction": self.direction,
            "catalysts": self.catalysts or [],
            "score_logic": self.score_logic,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }


class MarketDaily(Base):
    """市场原始指标日表（交易日为主键）"""
    __tablename__ = "market_daily"

    date = Column(Date, primary_key=True)
    index_close = Column(Float)          # 沪深300收盘
    volume_proxy = Column(Float)         # 量能代理：上证+深证成指成交量之和（亿股）
    turnover = Column(Float)             # 两市成交额（亿元，交易所官方，仅当日可得，历史为空）
    advance = Column(Integer)            # 上涨家数（仅当日可得）
    decline = Column(Integer)
    limit_up = Column(Integer)           # 真实涨停
    limit_down = Column(Integer)         # 真实跌停
    margin_balance = Column(Float)       # 融资余额（亿元，沪+深）
    margin_buy = Column(Float)           # 融资买入额（亿元，沪+深）
    bond_yield_10y = Column(Float)       # 中国10年国债收益率（%）
    qvix = Column(Float)                 # 50ETF期权波动率（%）
    if_basis = Column(Float)             # IF主力基差率（%）= (IF收盘/沪深300收盘-1)*100
    raw_json = Column(JSON)              # 采集异常等备注
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    def to_dict(self):
        return {
            "date": self.date.isoformat() if self.date else None,
            "index_close": self.index_close,
            "volume_proxy": self.volume_proxy,
            "turnover": self.turnover,
            "advance": self.advance,
            "decline": self.decline,
            "limit_up": self.limit_up,
            "limit_down": self.limit_down,
            "margin_balance": self.margin_balance,
            "margin_buy": self.margin_buy,
            "bond_yield_10y": self.bond_yield_10y,
            "qvix": self.qvix,
            "if_basis": self.if_basis,
            "raw_json": self.raw_json,
            "updated_at": self.updated_at.isoformat() if self.updated_at else None,
        }


class MarketValuationDaily(Base):
    """全市场估值与位置日表（顶层仪表盘，乐咕源）"""
    __tablename__ = "market_valuation_daily"

    date = Column(Date, primary_key=True)
    hs300_pe = Column(Float)               # 沪深300 滚动市盈率
    hs300_pb = Column(Float)               # 沪深300 市净率
    zz500_pe = Column(Float)               # 中证500 滚动市盈率
    zz500_pb = Column(Float)
    hs300_pe_pct = Column(Float)           # 10 年滚动分位（0-100，越高越贵）
    hs300_pb_pct = Column(Float)
    zz500_pe_pct = Column(Float)
    erp = Column(Float)                    # 股债性价比（1/PE×100 − 10Y国债，百分点）
    erp_pct = Column(Float)                # ERP 10 年分位（越高越便宜）
    pos_250 = Column(Float)                # 沪深300 在近 250 日高低区间的位置
    position_score = Column(Float, index=True)  # 全市场位置分（越高越贵/越热）
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    def to_dict(self):
        return {
            "date": self.date.isoformat() if self.date else None,
            "hs300_pe": self.hs300_pe,
            "hs300_pb": self.hs300_pb,
            "zz500_pe": self.zz500_pe,
            "zz500_pb": self.zz500_pb,
            "hs300_pe_pct": self.hs300_pe_pct,
            "hs300_pb_pct": self.hs300_pb_pct,
            "zz500_pe_pct": self.zz500_pe_pct,
            "erp": self.erp,
            "erp_pct": self.erp_pct,
            "pos_250": self.pos_250,
            "position_score": self.position_score,
            "updated_at": self.updated_at.isoformat() if self.updated_at else None,
        }


class MarketSentimentDaily(Base):
    """市场情绪复合指标日表"""
    __tablename__ = "market_sentiment_daily"

    date = Column(Date, primary_key=True)
    indicator_scores = Column(JSON)      # {指标key: {value, percentile, direction}}
    fear_greed = Column(Float, index=True)   # 恐贪指数 0-100
    fg_level = Column(String(10))        # 极度恐惧/恐惧/中性/贪婪/极度贪婪
    market_temperature = Column(Float)   # 市场温度 0-100（750日窗口）
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    def to_dict(self):
        return {
            "date": self.date.isoformat() if self.date else None,
            "indicator_scores": self.indicator_scores,
            "fear_greed": self.fear_greed,
            "fg_level": self.fg_level,
            "market_temperature": self.market_temperature,
            "updated_at": self.updated_at.isoformat() if self.updated_at else None,
        }


class IndustryDaily(Base):
    """申万一级行业日线（date+code 联合主键）"""
    __tablename__ = "industry_daily"

    date = Column(Date, primary_key=True)
    code = Column(String(10), primary_key=True)      # 801010
    name = Column(String(20))                        # 行业名称
    close = Column(Float)
    pct_chg = Column(Float)                          # 涨跌幅 %
    volume = Column(Float)                           # 成交量
    turnover = Column(Float)                         # 成交额（亿元）
    pe_ttm = Column(Float)                           # TTM 市盈率（仅当日更新）
    pb = Column(Float)                               # 市净率（仅当日更新）
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    def to_dict(self):
        return {
            "date": self.date.isoformat() if self.date else None,
            "code": self.code,
            "name": self.name,
            "close": self.close,
            "pct_chg": self.pct_chg,
            "volume": self.volume,
            "turnover": self.turnover,
            "pe_ttm": self.pe_ttm,
            "pb": self.pb,
            "updated_at": self.updated_at.isoformat() if self.updated_at else None,
        }


class IndustrySentimentDaily(Base):
    """行业情绪指标日表（date+code 联合主键）"""
    __tablename__ = "industry_sentiment_daily"

    date = Column(Date, primary_key=True)
    code = Column(String(10), primary_key=True)
    name = Column(String(20))
    sentiment = Column(Float, index=True)            # 情绪分 0-100
    delta5 = Column(Float)                           # 情绪分 5 日变化
    stage = Column(String(10), index=True)           # 萌芽/主升/过热/退潮/震荡
    components = Column(JSON)                        # {momentum:{value,pct},turnover_heat:{...},rs:{...},volatility:{...}}
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    def to_dict(self):
        return {
            "date": self.date.isoformat() if self.date else None,
            "code": self.code,
            "name": self.name,
            "sentiment": self.sentiment,
            "delta5": self.delta5,
            "stage": self.stage,
            "components": self.components,
            "updated_at": self.updated_at.isoformat() if self.updated_at else None,
        }


class MainlineJudgment(Base):
    """主线判断：量化工具日度结论 + DeepSeek 周度综合（date+tool 联合主键）"""
    __tablename__ = "mainline_judgments"

    date = Column(Date, primary_key=True)
    tool = Column(String(30), primary_key=True)      # incremental_capital/style_switch/high_low_switch/synthesis
    conclusion_json = Column(JSON)                   # 结构化结论（各工具字段不同）
    narrative_md = Column(Text)                      # 一句话结论（量化）或完整叙述（synthesis）
    created_at = Column(DateTime, default=datetime.utcnow)

    def to_dict(self):
        return {
            "date": self.date.isoformat() if self.date else None,
            "tool": self.tool,
            "conclusion_json": self.conclusion_json,
            "narrative_md": self.narrative_md,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }



# ── 已归档（2026-11 券商研究改建下线，数据已备份），保留定义以便恢复 ──
class AiMainline(Base):
    """月度 AI 投资主线（产业图谱环节级，month+segment_id 联合主键）"""
    __tablename__ = "ai_mainlines"

    month = Column(String(7), primary_key=True)       # 2026-07
    segment_id = Column(String(64), primary_key=True)  # graph_nodes.id（环节节点）
    segment_name = Column(String(200))
    rank = Column(Integer)                            # 当前排序（每日更新）
    score = Column(Float)                             # 当前得分 0-100（每日更新）
    logic_md = Column(Text)                           # 月初入选理由
    created_at = Column(DateTime, default=datetime.utcnow)

    def to_dict(self):
        return {
            "month": self.month,
            "segment_id": self.segment_id,
            "segment_name": self.segment_name,
            "rank": self.rank,
            "score": self.score,
            "logic_md": self.logic_md,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }


class AiMainlineScore(Base):
    """主线日度得分快照（date+segment_id 联合主键）"""
    __tablename__ = "ai_mainline_scores"

    date = Column(Date, primary_key=True)
    month = Column(String(7), index=True)
    segment_id = Column(String(64), primary_key=True)
    score = Column(Float)
    rank = Column(Integer)
    delta = Column(Float)                             # 较前一日得分变化
    note = Column(Text)                               # 边际变化归因（哪些信息驱动）

    def to_dict(self):
        return {
            "date": self.date.isoformat() if self.date else None,
            "month": self.month,
            "segment_id": self.segment_id,
            "score": self.score,
            "rank": self.rank,
            "delta": self.delta,
            "note": self.note,
        }


class MainlineSignalDaily(Base):
    """主线判断 v2：抱团三要素 + 高切低指数 + 风格信号 日表"""
    __tablename__ = "mainline_signals_daily"

    date = Column(Date, primary_key=True)
    ai_index = Column(Float)               # AI 主线代理指数（2020-01-02=1000 归一）
    excess_ret = Column(Float)             # AI 指数相对沪深300 的 60 日超额收益 %
    excess_peak = Column(Integer)          # 1=超额收益见顶（A卖）
    val_dispersion = Column(Float)         # 估值分化指数（31 行业 PE 横截面变异系数×100，仅部署日起有值）
    dispersion_peak = Column(Integer)      # 1=估值分化见顶（无数据则 None）
    margin_chg20 = Column(Float)           # 增量资金代理：融资余额 20 日变化率 %
    margin_peak = Column(Integer)          # 1=增量资金见顶
    sell_signal = Column(String(10))       # A卖/B卖/无
    hl_index = Column(Float)               # 高切低指数 0-100
    hl_zone = Column(String(10))           # 高位/低位/中性
    bond_state = Column(String(10))        # 下行/震荡/上行（10Y 国债 20 日变动）
    barbell = Column(String(20))           # 杠铃/反杠铃/中性
    ppi_yoy = Column(Float)                # PPI 当月同比（月度数据，ffill 到日）
    ppi_dir = Column(String(10))           # 回升/回落（近 3 期方向）

    def to_dict(self):
        return {
            "date": self.date.isoformat() if self.date else None,
            "ai_index": self.ai_index,
            "excess_ret": self.excess_ret,
            "excess_peak": self.excess_peak,
            "val_dispersion": self.val_dispersion,
            "dispersion_peak": self.dispersion_peak,
            "margin_chg20": self.margin_chg20,
            "margin_peak": self.margin_peak,
            "sell_signal": self.sell_signal,
            "hl_index": self.hl_index,
            "hl_zone": self.hl_zone,
            "bond_state": self.bond_state,
            "barbell": self.barbell,
            "ppi_yoy": self.ppi_yoy,
            "ppi_dir": self.ppi_dir,
        }


# ── 已归档（2026-11 券商研究改建下线，数据已备份），保留定义以便恢复 ──
class TickerDaily(Base):
    """标的池个股/ETF 日线（date+ticker 联合主键，新浪源，A股前复权）"""
    __tablename__ = "ticker_daily"

    date = Column(Date, primary_key=True)
    ticker = Column(String(20), primary_key=True)    # 688256.SH
    name = Column(String(50))
    open = Column(Float)
    high = Column(Float)
    low = Column(Float)
    close = Column(Float)
    volume = Column(Float)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    def to_dict(self):
        return {
            "date": self.date.isoformat() if self.date else None,
            "ticker": self.ticker,
            "name": self.name,
            "open": self.open,
            "high": self.high,
            "low": self.low,
            "close": self.close,
            "volume": self.volume,
            "updated_at": self.updated_at.isoformat() if self.updated_at else None,
        }


# ── 已归档（2026-11 券商研究改建下线，数据已备份），保留定义以便恢复 ──
# （本标记以下 Watchlist → DailyStance 七个类均属下线模块：关注列表/候选标的/预警/传导打分/环节映射/综合 stance）
class Watchlist(Base):
    """关注列表：工作台/预警围绕的核心标的集合（标的池 ∪ 池外宽基/行业 ETF）"""
    __tablename__ = "watchlist"

    ticker = Column(String(20), primary_key=True)      # 688256.SH / 510300.SH
    name = Column(String(50))
    market = Column(String(10))                        # A股/ETF（决定多空采集用哪个新浪接口）
    kind = Column(String(10))                          # 宽基ETF/行业ETF/主题ETF/个股
    note = Column(String(200))
    created_at = Column(DateTime, default=datetime.utcnow)

    def to_dict(self):
        return {
            "ticker": self.ticker,
            "name": self.name,
            "market": self.market,
            "kind": self.kind,
            "note": self.note,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }


class TickerCandidate(Base):
    """候选标的：月度复审从信息流中发现的高频未入库公司，人工确认后入图谱"""
    __tablename__ = "ticker_candidates"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(100), index=True)           # 公司名
    ticker = Column(String(20))                      # LLM 推测代码（可空，人工确认时可改）
    market = Column(String(10))                      # A股/美股（LLM 推测）
    segment_id = Column(String(64))                  # LLM 建议归属环节（可空）
    count = Column(Integer, default=0)               # 近 30 天出现次数
    sample_titles = Column(JSON)                     # 样例信息标题（≤3 条）
    status = Column(String(10), default="待处理", index=True)  # 待处理/已入库/已忽略
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    def to_dict(self):
        return {
            "id": self.id,
            "name": self.name,
            "ticker": self.ticker,
            "market": self.market,
            "segment_id": self.segment_id,
            "count": self.count,
            "sample_titles": self.sample_titles or [],
            "status": self.status,
            "created_at": self.created_at.isoformat() if self.created_at else None,
            "updated_at": self.updated_at.isoformat() if self.updated_at else None,
        }


class AlertRule(Base):
    """预警规则（MVP 内置五种，seed_alert_rules 初始化）"""
    __tablename__ = "alert_rules"

    rule_type = Column(String(30), primary_key=True)   # fg_extreme/sell_signal/trend_flip/score_delta/hot_event
    params = Column(JSON)                              # 各规则阈值参数
    enabled = Column(Integer, default=1)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    def to_dict(self):
        return {
            "rule_type": self.rule_type,
            "params": self.params,
            "enabled": self.enabled,
            "updated_at": self.updated_at.isoformat() if self.updated_at else None,
        }


class AlertLog(Base):
    """预警记录：规则触发留痕，/alerts/feed 供 KimiClaw 反向轮询转发微信"""
    __tablename__ = "alert_logs"

    id = Column(Integer, primary_key=True, index=True)
    rule_type = Column(String(30), index=True)
    object_key = Column(String(30))                  # 对象标识（ticker/规则对象），去抖用
    cn_date = Column(String(10), index=True)         # 中国时区日期，去抖用（同规则同对象当日不重复）
    title = Column(String(200))
    message = Column(Text)
    created_at = Column(DateTime, default=datetime.utcnow, index=True)

    def to_dict(self):
        return {
            "id": self.id,
            "rule_type": self.rule_type,
            "object_key": self.object_key,
            "cn_date": self.cn_date,
            "title": self.title,
            "message": self.message,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }


class EventImpact(Base):
    """事件→标的传导打分：事件对具体标的的利好/利空与强度（DeepSeek 评定）"""
    __tablename__ = "event_impacts"

    id = Column(Integer, primary_key=True, index=True)
    event_id = Column(Integer, index=True)             # events.id
    ticker = Column(String(20), index=True)
    ticker_name = Column(String(50))
    direction = Column(String(5), index=True)          # 利好/利空/中性
    strength = Column(Float)                           # 1-5（5=重大直接冲击）
    logic = Column(Text)                               # 一句话传导逻辑
    # 传导复盘（M2）：T+5/T+20 实际收益与超额（vs 沪深300，%），tasks_alert 日更回填
    fwd_ret_5 = Column(Float)
    excess_5 = Column(Float)
    fwd_ret_20 = Column(Float)
    excess_20 = Column(Float)
    created_at = Column(DateTime, default=datetime.utcnow)

    def to_dict(self):
        return {
            "id": self.id,
            "event_id": self.event_id,
            "ticker": self.ticker,
            "ticker_name": self.ticker_name,
            "direction": self.direction,
            "strength": self.strength,
            "logic": self.logic,
            "fwd_ret_5": self.fwd_ret_5,
            "excess_5": self.excess_5,
            "fwd_ret_20": self.fwd_ret_20,
            "excess_20": self.excess_20,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }


class SegmentIndustryMap(Base):
    """图谱环节 ↔ 申万一级行业 映射（多对多，LLM 构建 + 人工可改）。

    用途：把中观行业轮动（801xxx）与 AI 产业环节（seg-*）两套分类打通——
    行业卡可见关联环节/标的，环节卡可见对应申万行业的情绪/多空。
    """
    __tablename__ = "segment_industry_map"

    segment_id = Column(String(64), primary_key=True)
    industry_code = Column(String(10), primary_key=True)   # 801010
    note = Column(String(100))
    created_at = Column(DateTime, default=datetime.utcnow)

    def to_dict(self):
        return {"segment_id": self.segment_id, "industry_code": self.industry_code,
                "note": self.note,
                "created_at": self.created_at.isoformat() if self.created_at else None}


class DailyStance(Base):
    """每日综合 stance：宏观时机分 + 产业景气分 → 进攻/均衡/防守（规则合成，可解释）"""
    __tablename__ = "daily_stance"

    date = Column(Date, primary_key=True)
    timing_score = Column(Float)           # 市场时机分 0-100（越高越适合加仓）
    industry_score = Column(Float)         # 产业景气分 0-100（AI 产业温度）
    stance = Column(String(5), index=True)  # 进攻/均衡/防守
    participation_low = Column(Float)      # 参与度区间下限 %（重阳 CMSS 式仓位区间）
    participation_high = Column(Float)     # 参与度区间上限 %
    components = Column(JSON)              # 各输入项的值与贡献（可解释性）
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    def to_dict(self):
        return {
            "date": self.date.isoformat() if self.date else None,
            "timing_score": self.timing_score,
            "industry_score": self.industry_score,
            "stance": self.stance,
            "participation_low": self.participation_low,
            "participation_high": self.participation_high,
            "components": self.components,
            "updated_at": self.updated_at.isoformat() if self.updated_at else None,
        }


class MacroCycleDaily(Base):
    """宏观周期层日表（普林格四象限：PMI/PPI 方向 + 信用脉冲 + M1M2 剪刀差）"""
    __tablename__ = "macro_cycle_daily"

    date = Column(Date, primary_key=True)
    pmi = Column(Float)                    # 制造业 PMI（月度 ffill）
    pmi_dir = Column(String(5))            # 回升/回落/持平（近 3 期）
    ppi_yoy = Column(Float)                # PPI 当月同比
    ppi_dir = Column(String(5))
    m1_yoy = Column(Float)                 # M1 同比
    m2_yoy = Column(Float)                 # M2 同比
    m1_m2_gap = Column(Float)              # M1−M2 剪刀差（货币活化）
    gap_dir = Column(String(5))
    credit_impulse = Column(Float)         # 信用脉冲：社融增量 12M 滚动和同比 %
    credit_dir = Column(String(5))
    iav_yoy = Column(Float)                # 工业增加值同比
    cycle_phase = Column(String(5), index=True)  # 复苏/过热/滞胀/衰退
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    def to_dict(self):
        return {
            "date": self.date.isoformat() if self.date else None,
            "pmi": self.pmi,
            "pmi_dir": self.pmi_dir,
            "ppi_yoy": self.ppi_yoy,
            "ppi_dir": self.ppi_dir,
            "m1_yoy": self.m1_yoy,
            "m2_yoy": self.m2_yoy,
            "m1_m2_gap": self.m1_m2_gap,
            "gap_dir": self.gap_dir,
            "credit_impulse": self.credit_impulse,
            "credit_dir": self.credit_dir,
            "iav_yoy": self.iav_yoy,
            "cycle_phase": self.cycle_phase,
            "updated_at": self.updated_at.isoformat() if self.updated_at else None,
        }


class TrendSignalDaily(Base):
    """多空趋势信号日表（date+object_type+code 联合主键）。

    同花顺 K线「多空趋势」指标的复现（民间逆向公式，非官方）：
    VAR2 = 100 - 90*(HHV(H,21)-C)/(HHV(H,21)-LLV(L,21))
    VAR3 = 100 - MA(100*(HHV(H,6)-C)/(HHV(H,6)-LLV(L,6)), 34)
    多点 = VAR2 上穿 MA(VAR3,6)；空点 = 下穿。signal ∈ 多/空/NULL。
    """
    __tablename__ = "trend_signal_daily"

    date = Column(Date, primary_key=True)
    object_type = Column(String(10), primary_key=True)   # index/industry/ticker
    code = Column(String(20), primary_key=True)          # sh000300 / 801010 / 688256.SH
    name = Column(String(50))
    close = Column(Float)
    var2 = Column(Float)
    var3_ma = Column(Float)
    signal = Column(String(5), index=True)               # 多/空/NULL
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    def to_dict(self):
        return {
            "date": self.date.isoformat() if self.date else None,
            "object_type": self.object_type,
            "code": self.code,
            "name": self.name,
            "close": self.close,
            "var2": self.var2,
            "var3_ma": self.var3_ma,
            "signal": self.signal,
            "updated_at": self.updated_at.isoformat() if self.updated_at else None,
        }


class LowfreqDaily(Base):
    """低频择时指标日表（券源管理汇报方法论数据底座，交易日为主键）"""
    __tablename__ = "lowfreq_daily"

    date = Column(Date, primary_key=True)
    anchor_dev = Column(Float)             # 沪深300收盘 vs 五年均线(MA1250) 偏离度 %（MA不足1250日为空）
    fund_3y_ann = Column(Float)            # 中证偏股基金指数(930950) 3年滚动年化收益 %
    equity_bond_gap = Column(Float)        # 偏股(930950)−债券(H11023)基金近3年累计收益差 pct
    zz500_seg_dir = Column(String(4))      # 中证500 ZigZag 当前有效段方向：上涨/下跌
    zz500_seg_amp = Column(Float)          # 当前段幅度 %（带正负号，下跌为负）
    zz500_seg_pct = Column(Float)          # 当前段 |幅度| 在同类历史段中的分位 0-100
    zz500_seg_days = Column(Integer)       # 当前段持续交易日数
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    def to_dict(self):
        return {
            "date": self.date.isoformat() if self.date else None,
            "anchor_dev": self.anchor_dev,
            "fund_3y_ann": self.fund_3y_ann,
            "equity_bond_gap": self.equity_bond_gap,
            "zz500_seg_dir": self.zz500_seg_dir,
            "zz500_seg_amp": self.zz500_seg_amp,
            "zz500_seg_pct": self.zz500_seg_pct,
            "zz500_seg_days": self.zz500_seg_days,
            "updated_at": self.updated_at.isoformat() if self.updated_at else None,
        }


class LowfreqFundDaily(Base):
    """基金指数日线缓存（930950 偏股 / H11023 债券，增量拉取避免每次全量）"""
    __tablename__ = "lowfreq_fund_daily"

    date = Column(Date, primary_key=True)
    code = Column(String(10), primary_key=True)     # 930950 / H11023
    close = Column(Float)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    def to_dict(self):
        return {
            "date": self.date.isoformat() if self.date else None,
            "code": self.code,
            "close": self.close,
            "updated_at": self.updated_at.isoformat() if self.updated_at else None,
        }


class StrategyCard(Base):
    """策略技巧库：方法论中心策略卡（由前端硬编码迁移入库，seed_strategies 播种）。

    category ∈ 抓主线/宏观周期/市场情绪/波段择时/低频配置；
    indicator_keys 关联指标注册表的指标 key（可为空，如纯文案卡）。"""
    __tablename__ = "strategy_cards"

    id = Column(Integer, primary_key=True, autoincrement=True)
    key = Column(String(40), unique=True, index=True)   # 稳定标识，如 "lin_group_threesome"
    name = Column(String(100))
    category = Column(String(20), index=True)           # 抓主线/宏观周期/市场情绪/波段择时/低频配置
    summary = Column(String(300))                       # 一句话说明
    logic = Column(Text)                                # 策略逻辑
    usage = Column(Text)                                # 主要用法
    indicator_keys = Column(JSON)                       # list[str]，关联指标 key
    rules = Column(JSON)                                # list[str]，判断规则文字条
    source = Column(String(100))                        # 出处
    enabled = Column(Integer, default=1)                # 0=下架（列表接口只返回 enabled=1）
    sort_order = Column(Integer, default=0)
    manual_edited = Column(Integer, default=0)          # 1=人工编辑过，种子不覆盖
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    def to_dict(self, full=True):
        d = {
            "id": self.id,
            "key": self.key,
            "name": self.name,
            "category": self.category,
            "summary": self.summary,
            "source": self.source,
            "indicator_keys": self.indicator_keys or [],
            "sort_order": self.sort_order,
        }
        if full:
            d.update({
                "logic": self.logic,
                "usage": self.usage,
                "rules": self.rules or [],
                "enabled": self.enabled,
                "manual_edited": self.manual_edited,
                "created_at": self.created_at.isoformat() if self.created_at else None,
                "updated_at": self.updated_at.isoformat() if self.updated_at else None,
            })
        return d


# ═══════════════ RBAC（2026-11 券商研究）：JWT 登录 + 用户/角色/菜单权限 ═══════════════

class User(Base):
    """用户：username 唯一，status=active/disabled；密码只存 bcrypt 哈希"""
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)
    username = Column(String(50), unique=True, index=True)
    password_hash = Column(String(200))
    display_name = Column(String(100))
    status = Column(String(20), default="active")
    last_login_at = Column(DateTime)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class Role(Base):
    """角色：code 为稳定标识，如 admin/editor/viewer"""
    __tablename__ = "roles"

    id = Column(Integer, primary_key=True, index=True)
    code = Column(String(50), unique=True, index=True)
    name = Column(String(100))
    note = Column(Text)


class UserRole(Base):
    """用户↔角色，(user_id, role_id) 联合唯一"""
    __tablename__ = "user_roles"
    __table_args__ = (UniqueConstraint("user_id", "role_id", name="uq_user_roles"),)

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), index=True)
    role_id = Column(Integer, ForeignKey("roles.id"), index=True)


class Menu(Base):
    """菜单树：父节点=模块，子节点=页面；授权粒度到页面"""
    __tablename__ = "menus"

    id = Column(Integer, primary_key=True, index=True)
    parent_id = Column(Integer, ForeignKey("menus.id"), nullable=True, index=True)
    code = Column(String(50), unique=True, index=True)
    name = Column(String(100))
    path = Column(String(200))
    sort_order = Column(Integer, default=0)


class RoleMenu(Base):
    """角色↔菜单，(role_id, menu_id) 联合唯一"""
    __tablename__ = "role_menus"
    __table_args__ = (UniqueConstraint("role_id", "menu_id", name="uq_role_menus"),)

    id = Column(Integer, primary_key=True, index=True)
    role_id = Column(Integer, ForeignKey("roles.id"), index=True)
    menu_id = Column(Integer, ForeignKey("menus.id"), index=True)



class AppVersion(Base):
    """全量 APP 版本台账；身份不依赖 AIHOT 精选或主站 InfoItem。"""
    __tablename__ = "app_versions"
    __table_args__ = (
        UniqueConstraint("store", "app_key", "external_version_id", name="uq_app_version_identity"),
        CheckConstraint("quality IN ('valid','vague','duplicate','undisclosed')", name="ck_app_version_quality"),
        CheckConstraint("features_status IN ('pending','processing','done','failed')", name="ck_app_version_features_status"),
    )

    id = Column(Integer, primary_key=True, index=True)
    app_key = Column(String(120), nullable=False, index=True)
    broker = Column(String(100), index=True)
    app_name = Column(String(150))
    store = Column(String(40), nullable=False, index=True)
    platform = Column(String(40), nullable=False)
    store_app_id = Column(String(120))
    package = Column(String(200))
    version = Column(String(120))
    version_code = Column(String(120))
    external_version_id = Column(String(160), nullable=False)
    published_at = Column(DateTime, index=True)
    notes = Column(Text)
    notes_hash = Column(String(64), index=True)
    quality = Column(String(20), nullable=False, default="undisclosed")
    raw_payload = Column(JSON)
    url = Column(Text, nullable=False)
    first_observed_at = Column(DateTime, nullable=False, default=datetime.utcnow)
    last_observed_at = Column(DateTime, nullable=False, default=datetime.utcnow)
    features_status = Column(String(20), nullable=False, default="pending", index=True)
    input_hash = Column(String(64), index=True)
    extracted_at = Column(DateTime)
    extraction_error = Column(Text)
    created_at = Column(DateTime, nullable=False, default=datetime.utcnow)
    updated_at = Column(DateTime, nullable=False, default=datetime.utcnow, onupdate=datetime.utcnow)


class AppFeature(Base):
    """版本内的一个目录功能点；item_id 等旧字段仅为 legacy 兼容保留。"""
    __tablename__ = "app_features"
    __table_args__ = (
        UniqueConstraint("item_id", "domain", "feature", name="uq_app_feature"),
        UniqueConstraint("app_version_id", "feature_key", name="uq_app_feature_version_key"),
    )

    id = Column(Integer, primary_key=True, index=True)
    app_version_id = Column(Integer, ForeignKey("app_versions.id"), index=True)
    feature_key = Column(String(120), index=True)
    item_id = Column(Integer, ForeignKey("info_items.id"), index=True)
    broker = Column(String(100), index=True)
    app_name = Column(String(100))
    version = Column(String(50))
    published_at = Column(DateTime, index=True)
    domain = Column(String(50), index=True)
    feature = Column(Text)
    evidence = Column(Text)
    url = Column(Text)
    created_at = Column(DateTime, default=datetime.utcnow)


class AppFeatureState(Base):
    """人工/官方证据；无记录且没有自动证据时由查询层返回 unknown。"""
    __tablename__ = "app_feature_states"
    __table_args__ = (
        UniqueConstraint("app_key", "feature_key", name="uq_app_feature_state"),
        CheckConstraint("state IN ('covered','absent')", name="ck_app_feature_state"),
        CheckConstraint("length(trim(evidence_url)) > 0", name="ck_app_feature_state_url"),
        CheckConstraint("verified_at IS NOT NULL", name="ck_app_feature_state_verified_at"),
    )

    id = Column(Integer, primary_key=True, index=True)
    app_key = Column(String(120), nullable=False)
    feature_key = Column(String(120), nullable=False, index=True)
    state = Column(String(12), nullable=False)
    evidence_url = Column(Text, nullable=False)
    note = Column(Text)
    verified_at = Column(DateTime, nullable=False)
    verified_by = Column(String(100))
    created_at = Column(DateTime, nullable=False, default=datetime.utcnow)
    updated_at = Column(DateTime, nullable=False, default=datetime.utcnow, onupdate=datetime.utcnow)


class AppObservation(Base):
    """个人体验记录。独立于公开证据，不参与自动提取和功能矩阵。"""
    __tablename__ = "app_observations"

    id = Column(Integer, primary_key=True)
    owner_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    app_key = Column(String(120), nullable=False)
    topic = Column(String(40), nullable=False)
    platform = Column(String(16), nullable=False)
    version = Column(String(60), nullable=False)
    observed_on = Column(Date, nullable=False)
    finding = Column(String(20), nullable=False)
    note = Column(Text, nullable=False)
    revision = Column(Integer, nullable=False, default=1)
    updated_at = Column(DateTime, nullable=False, default=datetime.utcnow, onupdate=datetime.utcnow)


class BrokerFeedback(Base):
    __tablename__ = "broker_feedback"

    item_id = Column(String(80), primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    original_line = Column(String(32), nullable=False)
    choice = Column(String(32), nullable=False)
    updated_at = Column(DateTime, nullable=False, default=datetime.utcnow)


class AppFollow(Base):
    __tablename__ = "app_follows"

    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    app_key = Column(String(120), primary_key=True)


class ContractIntake(Base):
    """Private admin working copies, deliberately outside the published catalog."""
    __tablename__ = "contract_intake"
    digest = Column(String(64), primary_key=True)
    name = Column(String(200), nullable=False)
    media = Column(String(8), nullable=False)
    original = Column(LargeBinary, nullable=False)
    uploader = Column(Integer, nullable=False)
    created = Column(DateTime, nullable=False, default=datetime.utcnow)
    legal = Column(String(80), nullable=False)
    kind = Column(String(20), nullable=False)
    version = Column(String(80), nullable=False)
    effective = Column(Date)
    note = Column(String(300), nullable=False, default="")
    analysis = Column(JSON, nullable=False)
    count = Column(Integer, nullable=False)
    reviewer = Column(Integer)
    revision = Column(Integer, nullable=False, default=1)
