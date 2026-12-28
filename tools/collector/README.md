# 资讯简报

用自己的资料搭建中文阅读站。按来源整理报道，把同一事件的多篇文章放到一起，保留可回到原文的索引。内置融资融券、财富管理和交易终端等示例分类。

**本地演示默认关闭采集、模型调用、消息推送和搜索引擎提交。** 五个示例信源均为虚构且停用，地址使用保留域名 `.invalid`。试用无需订阅、模型密钥或真实文章。

![资讯简报在本地展示三篇虚构的精选文章](docs/demo.png)

## 先看看分类

安装 Node.js 24.22.1 或更新的 24.x 版本，在本目录执行。

```sh
npm ci --no-audit --no-fund
npm run demo
```

首次安装需要联网下载依赖。分类命令在本机读取五条虚构样本，无需数据库，直接执行 `industry/business-taxonomy.ts` 中的规则。

| 示例资料 | 业务 | 子类 | 优先级 |
|---|---|---|---|
| 融资融券标的名单调整 | 融资融券 | 规则与标的 | P0 |
| APP 新增合约批量展期查询 | 融资融券 | 产品与功能 | P1 |
| 如何阅读信用合约 | 融资融券 | 投教营销 | P2 |
| 网格交易暂停与恢复 | 交易终端 | — | — |

优先级用于整理资料。示例不构成投资建议。

## 在本机打开网页

除了 Node.js，还需要带 BuildKit 的 Docker 和 Docker Compose v2。在项目根目录执行以下命令。只想试网页时，可以跳过上面的本地依赖安装。

```sh
node scripts/init-env.ts
docker compose up -d --build
docker compose ps
```

当数据库健康、`setup` 正常退出且 `api`、`worker`、`web` 都已启动时，访问 [首页](http://localhost:3000) 和 [管理入口](http://localhost:3000/admin/login)。管理员密码只保存在本地 `.env` 的 `ADMIN_PASSWORD` 中。请妥善保管，勿提交或截图分享。

首页初始为空。需要体验筛选、收藏和详情时，在**全新演示库**中执行一次以下可选命令。

```sh
docker compose run --rm --no-deps setup node scripts/demo.ts --write-local-demo
```

刷新页面后可见 3 篇示例精选，[全部动态](http://localhost:3000/all) 可见 5 篇。业务分类由本地规则生成。精选位置为演示预设，不生成模型分数。原文地址是占位符，无法访问。重复执行不会新增副本。已修改过信源或已有其他稿件的库会拒绝导入。

停止时运行 `docker compose down`。数据库保存在独立的命名卷中。再次打开只需 `docker compose up -d`。

## 从哪里开始改

| 目标 | 入口 |
|---|---|
| 配置网站、图标与政策文本 | [本地定制](docs/customize.md) · [站点目录](site/) |
| 理解行业规则、优先级、信源和选稿 | [行业目录](industry/) · [信源配置](docs/sources.md) · [精选](docs/selection.md) |
| 了解归组、订阅、API 和 MCP | [归组说明](docs/grouping.md) · [架构](docs/architecture.md) |
| 本地运行、测试与更新 | [运行说明](docs/deploy.md) · [贡献指南](CONTRIBUTING.md) |
| 数据权限与安全检查 | [安全说明](SECURITY.md) · [许可与第三方材料](docs/licenses.md) |

使用规则和隐私说明均为**待填写模板**。提供公开服务前，请先核实内容权利、数据处理方式、运营责任与对外联系信息。真实信源和付费服务均需另行配置。

## 许可

本项目基于 [AIHOT](https://github.com/KKKKhazix/AIHOT) 开发。感谢数字生命卡兹克及上游贡献者。上游代码和本项目新增代码按 [MIT](LICENSE) 分发，原版权与 [声明](NOTICE) 保留。上游名称和标志不在 MIT 授权范围。`@aihot/*` 仅为兼容原有工作区而保留的内部标识。字体、第三方依赖和外部内容按各自条款使用。
