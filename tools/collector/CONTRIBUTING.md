# 参与开发

建议用小范围变更呈现一个可复现的问题、处理方式和验证结果。样例请使用 `.invalid` 地址与虚构资料，不提交账户信息、真实信源清单、服务密钥、受限材料或构建目录。

## 本地检查

准备 Node.js 24.22.1 或更高版本的 24.x、Git、OpenSSL 和 npm。先执行以下步骤。

```sh
npm ci --no-audit --no-fund
npm run typecheck
npm run build -w @aihot/web
npm run test:standalone
```

前端测试使用生成后的站点和内置测试 API。Linux 上 Playwright 安装系统依赖可能需要管理员权限。已有依赖时可以去掉 `--with-deps`。

```sh
npx playwright install --with-deps --no-shell chromium webkit
npm run test:web
```

后端测试使用 PostgreSQL 17 和相同主版本的 `pg_dump`、`pg_restore`。仅在隔离的测试环境中设置 `DATABASE_URL`，库名须以 `_test` 或 `_ci` 结尾。测试角色需要创建和删除临时数据库的权限。清除当前终端继承的模型、采集、通知和代理凭据，测试会自行启动本地模拟服务。

```sh
export DATABASE_URL=postgresql://localhost:5432/news_brief_test
npm test
```

空库连接示例依赖本机的 PostgreSQL 认证方式。连接失败时，请检查角色、端口和本地认证配置，勿在提交或日志中留下密码。涉及数据库迁移时，在已有 Git 基线的检出目录运行 `node scripts/check-migrations.ts --base <基线提交>`。已发布的迁移文件保持不变，新增迁移用独立文件。

## 提交前

- 检查 `git status --short` 和 `git diff --cached`，尤其留意本地配置、程序生成的日志和缓存。
- 修改规则时同时提供正例、相近反例和边界条件。可先运行 `npm run demo` 观察结果。
- 调整站点名称时同步检查分享图、图标、API 元数据和两个政策模板。引入字体、图片或依赖时记录许可来源。
- 代码贡献按仓库的 MIT 许可提供。请确认有权提交新增材料，保留第三方声明。
