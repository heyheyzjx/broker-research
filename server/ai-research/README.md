# 研究主站

用[临时预览](../../README.md)体验投研实验室、业务对读、资讯分类和交易终端。信号研究、复盘和回测的规则及输入格式见[实验室手册](research-lab/README.md)。以下流程单独验证登录、权限和持久化。空白站点不会主动导入预览数据。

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

冒烟测试使用本地初始密码，验证登录和注销、未授权访问以及 49 个功能定义。第二条命令停止并移除本演示的容器，保留数据库卷。继续使用原有数据时请保留原来的 `.env`。

## 测试

进入本目录，使用 Node.js 24 并建立独立 Python 3.11 环境。浏览器测试使用 Chromium 或可执行名为 `chromium` 的 Chrome。服务只在本机端口提供临时合成数据。

```sh
python -m pip install -r backend/requirements.txt -r ../../tools/ai-render/requirements.txt
python -B backend/run_tests.py
python -B scripts/test_browser.py
node --test frontend/tests/broker-terminal.test.mjs frontend/tests/signal-lab/*.test.mjs
python -B frontend/tests/signal-lab/ui_smoke.py
```

要覆盖缓存恢复和锁的测试，启动专用的临时 Redis，分别设置 `RECOVERY_TEST_REDIS` 和 `REDIS_URL`，指向本机该实例的两个空逻辑数据库。请勿复用任何业务数据库或缓存。回归测试会把应用复制到临时目录，换用离线构造的产品案例。其中会出现行业通用名称，用于检验同名、别名和跨产品歧义，商店标识和记录均为模拟值。

## 配置与许可

- 仅提供本地演示。实际部署需要单独配置身份、证书、数据源、保留周期、权限和备份。
- 站点配置与应用身份样例在 `backend/app/data`。示例只保留功能分类与虚构的产品标识。数据库连接和 JWT 签名必须显式配置。
- 数据库迁移文件用于比对既有结构。新演示数据库由初始化容器建表，无需手动运行历史迁移。
- 请参阅仓库根目录的 [LICENSE](../../LICENSE) 及 [NOTICE](../../NOTICE)。

### 安卓两融披露与日常检查

「功能矩阵」和「功能对比」的「安卓两融」只显示能回查到小米本版更新原句的项目。应用宝提供同一产品的核对信息，两家商店的版本号和日期各自保存。未披露表示缺少符合条件的说明。历史回顾、软件介绍、模拟账户和计划中的功能不能作为已支持的依据。相同版本材料发生变化时，整对版本留待复核。

示例配置不联网采集。运行时只有显式设置 `APP_ANDROID_RELEASES=1` 且原有版本同步已启用，才会在同步后逐次核对已登记的安卓产品。目录须使用经许可的真实包名和发行方，安装版本历史迁移，并确认没有其他采集任务在写入同一商店。每次至多处理一款，每天每款最多完成一次核对，遵守访问规则和服务端退避。可在运行概览查看核对进度。关闭开关会停止后续核对，保留历史版本。

安卓原句按本地规则核对，不入日常模型队列。文字抽取的独立路由需完整填写 `APP_FEATURE_BASE_URL`、`APP_FEATURE_MODEL`、`APP_FEATURE_API_KEY`。不填写时沿用已有路由，配置不全会停用该项。定时任务、模型列表和真实抽取分别计时。只有运维明确请求验收，才会向独立路由发送一条已核实的版本原句，计入当日请求，不写入模型生成的功能。
