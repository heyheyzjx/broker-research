# 在本地运行

演示站使用 Node.js 24 和 PostgreSQL 17。初始信源均为虚构且停用，允许直接体验的资料只来自明确选择的本地示例。默认配置不会请求真实模型。

## Docker

需要带 BuildKit 的 Docker、Compose v2 和 Node.js 24.22.1 或更新的 24.x 版本。请在项目根目录操作。首次构建需要联网获取官方镜像、Debian 软件包和 npm 依赖。

```sh
node scripts/init-env.ts
docker compose config --quiet
docker compose up -d --build
docker compose ps -a
```

`setup` 负责迁移表结构和创建示例信源，退出码 0 表示已完成。数据库只在 Compose 网络内可见。网页仅在 [本机 3000 端口](http://localhost:3000) 提供访问。[健康检查](http://localhost:3000/api/health) 应返回 JSON。

初始管理员密码、数据库密码、会话密钥和图片签名密钥由初始化命令分别随机生成。不要把 `.env` 放到公共目录。初始化程序遇到已有文件会退出，已保存的数据库卷需要与原数据库密码配套。

| 情况 | 操作 |
|---|---|
| 首次访问看到空列表 | 这是空库的初始状态。需要示例时按下一节导入。 |
| 端口被占用 | 在 `.env` 同时设置 `PORT=3100` 和 `SITE_URL=http://localhost:3100`，再运行 `docker compose up -d`。 |
| 初始服务未就绪 | 检查 `docker compose ps -a` 和 `docker compose logs --tail 40 setup api web`。分享日志前先脱敏。 |
| 停止与重启 | `docker compose down` 保留命名卷，`docker compose up -d` 使用原卷重新启动。 |
| 另开一套干净演示环境 | 使用独立目录、空闲端口和另一个 Compose 项目名，例如 `docker compose -p brief_sandbox up -d --build`。后续命令也要带同一个项目名。 |

### 可选的本地资料

在原始信源未修改且库中没有其他文章时执行以下命令。

```sh
docker compose run --rm --no-deps setup node scripts/demo.ts --write-local-demo
```

程序检查数据库目标、外部操作开关、五个示例源的配置与已有文章。写入在单个事务内完成。导入后可查看精选、全部动态、分类和条目详情，搜索“展期”或“网格”。已有相同示例时不会重复导入。页面可能有短暂缓存。

演示不触发抓取、模型推理或外部推送。为防止和真实资料混杂，请另建独立环境再接入自有信源。需要只读查看历史材料时，可在容器中运行以下示例，最后的参数是 UTC 截止时间。统计范围遵循历史规则，其中 `articles` 范围排除独立 APP 更新源。

```sh
docker compose run --rm --no-deps setup node scripts/history-worker.ts plan articles 2026-01-01T00:00:00.000Z
```

历史命令仅允许 `plan`。其他维护脚本可能有独立写入能力，执行前请阅读源码并使用隔离副本。

### 自有证书

企业代理使用自签根证书时，只应使用管理员提供且已核实的公开 CA 证书。可以在单次镜像构建时使用 BuildKit 的可选挂载，保留 npm 对 HTTPS 证书的校验。

```sh
docker build --secret id=npm_ca,src=/absolute/path/ca.crt -t news-brief-app .
docker compose up -d --no-build
```

不要把证书内容或私钥写到 Dockerfile、镜像层或仓库中。

## 不用 Docker

准备专用本地 PostgreSQL 17 数据库和可读写该库的用户。示例假设 `createdb` 可使用本地身份创建数据库，且应用可用同一身份通过本机回环地址连接。实际认证方式请按本机 PostgreSQL 配置调整。

```sh
npm ci --no-audit --no-fund
node scripts/init-env.ts
createdb news_brief_local
```

在 `.env` 中设置 `DATABASE_URL=postgresql://127.0.0.1:5432/news_brief_local`。确认仅连接到新建的本地库。下面前两条命令各执行一次，后两条命令在不同终端中运行。

```sh
npm run db:migrate
node --env-file=.env scripts/seed.ts
npm run dev:api
npm run dev:web
```

需要观察后台任务时，在第三个终端执行 `npm run dev:worker`。保持所有外部开关关闭。这个方式可用 `npm run demo` 查看规则命中结果，写入示例只对专用 Compose 库开放。浏览器访问 `http://localhost:3000`。测试请另建隔离环境，参阅[贡献指南](../CONTRIBUTING.md)。

## 配域名和 HTTPS

本项目只包含本机演示配置。面向公网之前，需自行评估内容授权、登记要求、后台身份验证、密钥管理、反向代理、流量限制、TLS 和数据保护。`SITE_URL` 决定绝对网址。仅当可信反向代理已处理来源地址且直连受限时才启用 `TRUST_PROXY`。请避免将后台页面缓存到共享网络。

## 更新

保存原始版本、配置与数据卷的独立备份，在另一个数据库恢复验证后再试迁移。检查 `database/migrations/` 以及模块迁移的兼容性。新镜像首次启动时 `setup` 会执行迁移。回退时同时核实旧程序与现有表结构是否匹配。重要资料请保留可恢复快照。

此处没有远程发布权限或生产发布命令。默认生成的凭据供本机演示使用。
