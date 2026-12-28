# 研究主站

体验业务对读、资讯分类和交易终端页面可直接使用[临时预览](../../README.md)。以下流程单独验证登录、权限和持久化。空白站点不会主动导入预览数据。

## 启动本地站点

准备 Docker Compose v2 和 Python 3.11。进入 `server/ai-research`，首次执行以下命令。

```sh
python3 scripts/init_env.py
docker compose build backend frontend
docker compose up --no-build -d
docker compose ps
```

打开 [本机站点](http://127.0.0.1:8090/login.html)，使用 `admin` 和本目录 `.env` 中的 `ADMIN_PASSWORD` 登录。初始化工具单独生成数据库、签名和管理员凭据，遇到已有文件会退出。管理员建成后，重新运行初始化容器不会覆盖密码。在已有环境中请通过用户管理修改密码。

默认仅向本机开放前端。数据库、缓存、应用服务和初始化进程使用内部网络。演示不启动采集调度、模型、后台任务或外部推送。需要聚合资料的页面会显示无数据或数据源暂不可用。

```sh
python3 scripts/smoke.py
docker compose down
```

冒烟测试使用本地初始密码，验证登录和注销、未授权访问以及 48 个功能定义。第二条命令停止并移除本演示的容器，保留数据库卷。继续使用原有数据时请保留原来的 `.env`。

## 测试

进入本目录，建立独立 Python 3.11 环境后运行。浏览器测试使用 Chromium 或可执行名为 `chromium` 的 Chrome。服务只在本机端口提供临时合成数据。

```sh
python -m pip install -r backend/requirements.txt -r ../../tools/ai-render/requirements.txt
python -B backend/run_tests.py
python -B scripts/test_browser.py
node --test frontend/tests/broker-terminal.test.mjs
```

要覆盖缓存恢复和锁的测试，启动专用的临时 Redis，分别设置 `RECOVERY_TEST_REDIS` 和 `REDIS_URL`，指向本机该实例的两个空逻辑数据库。请勿复用任何业务数据库或缓存。回归测试会把应用复制到临时目录，换用离线构造的产品案例。其中会出现行业通用名称，用于检验同名、别名和跨产品歧义，商店标识和记录均为模拟值。

## 配置与许可

- 仅提供本地演示。实际部署需要单独配置身份、证书、数据源、保留周期、权限和备份。
- 站点配置与应用身份样例在 `backend/app/data`。示例只保留功能分类与虚构的产品标识。数据库连接和 JWT 签名必须显式配置。
- 数据库迁移文件用于比对既有结构。新演示数据库由初始化容器建表，无需手动运行历史迁移。
- 请参阅仓库根目录的 [LICENSE](../../LICENSE) 及 [NOTICE](../../NOTICE)。
