# 定制站点与行业

## 站点

1. 在 `site/site.ts` 中设置站名、页面标题、简介、联系渠道和机构信息。`SITE.subject` 也会进入报头。工具前缀 `SITE.mcpPrefix` 是外部接口的一部分，已有客户端时应考虑迁移兼容。
2. 更换 `site/brand/logo.svg` 和 `site/brand/Logo.tsx` 中的图形。按锁文件安装依赖后运行 `npm run brand`，用本地字体重新生成 PNG、ICO 和四种报头。字库没有对应字形时生成会停止。替换字体需核实其许可。
3. 检查 `site/public/` 的 API 描述、站点清单与抓取策略。填写 `site/pages/terms.md`、`site/pages/privacy.md`。公开服务前还需完善数据处理方式、保存期限、纠错及联系渠道。
4. 更新 `site/changelog.json` 并重新构建网页，核对移动端和桌面端的标题、图标、分享图和政策页面。

## 分类与资料

- `industry/business-taxonomy.ts` 包含融资融券、财富管理、交易终端、机构与行业的分类逻辑。`industry/selection.ts` 提供选稿门槛和常规通知判断。`industry/taxonomy.ts` 中的机构和域名是识别词典，不会据此创建信源。
- `industry/topics.json` 配置主题，`industry/prompts/` 放置模型提示词。`npm run demo` 只运行分类规则。模型评分、事件归并和摘要需要另外配置。
- 本地示例中，`P0` 用于规则、标的、额度、利率等变化，`P1` 用于产品功能，`P2` 包含投教与其他两融材料，`P3` 用于同业数据。判断要同时考虑上下文，不能仅看到“融资”就当成两融。
- 业务规则见 `tests/broker-business-taxonomy.standalone.test.ts` 与 `tests/margin-material.standalone.test.ts`。请同时检查排除案例，如企业融资、普通账户和其他市场业务。

## 接入自有信源

保留仓库中的虚构样例。在单独的私有部署内，按[信源说明](sources.md)预览并核实授权范围后再创建真实来源。预览会请求目标地址。请勿向测试网站、仓库或工单粘贴带凭据的 URL。

`scripts/seed.ts` 仅新增缺少的信源。重跑时保留数据库里已有的编辑结果。未提供 `enabled` 的记录保持停用。默认同时关闭网页全文和数据转载。

## 模型与推送

确认来源允许相应的数据处理后，再在私有环境配置提供方、模型、密钥和费用控制。默认 `LLM_BASE_URL`、`LLM_API_KEY` 和 `LLM_MODEL` 均为空。`MODEL_CALLS_ENABLED` 控制模型调用，`COLLECT_ENABLED` 控制定时采集。消息推送、内部告警和搜索引擎提交另有独立开关。模型预设见 `site/models.ts`。

不要向公开源码、公共 CI 或测试日志提供真实凭据。首次验证建议使用本地模拟接口，核对调用回执、错误处理与数据范围。
