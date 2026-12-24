# AXIA

AXIA 是一款支持多账户、持仓、交易、收益分析和 AI 研究的个人资产管理应用。行情可能延迟，分析仅供参考。

## 运行

使用 Node.js 22 或 24，执行 `npm ci`、`npm run test:run` 和 `npm run build`。无数据库时，可通过 `npm run local` 在本机使用独立的浏览器账本。云端使用 `npm start`。本机账本不会自动上传，迁移前应导出 JSON 备份。

## 发布到 Vercel

1. 核实原 PostgreSQL 项目并备份。新版本只使用 [初始化脚本](database/migrations/001_initial.sql)，可以在目标库的 SQL 编辑器运行。旧版 `supabase/migrations` 仅供查阅，切勿重跑旧脚本。新版初始化不会复制或删除旧账户。
2. 在服务端配置 `DATABASE_URL` 或使用现有的唯一 Supabase 集成。使用 PostgreSQL 13 以上版本、TLS 和连接池。数据库凭据不得使用公开变量前缀。生产和预览应分别使用隔离的数据库。
3. 同库旧版 Supabase 账号可使用 database/optional 中的脚本保留原认证。仅适用于经核对没有业务记录的旧账本，若发现记录则会中止。保留原项目的 NEXT_PUBLIC_SUPABASE_URL 与 NEXT_PUBLIC_SUPABASE_ANON_KEY。跨库迁移另需备份和密码重置服务，切勿在同库重复运行跨库迁移脚本。
4. 在 Vercel 生产环境配置 `DEEPSEEK_API_KEY`。不配置时可用本地分析。公开注册，登录后才能调用服务端 AI。对话与持仓识别共享 `AXIA_AI_MONTHLY_CNY`，默认每月 10 元，设为 0 可停用。应用按估算费用预留额度，实际扣款以服务商为准。
5. 密码重置需要 `PASSWORD_RESET_WEBHOOK_URL` 和可选的 `PASSWORD_RESET_WEBHOOK_SECRET`。未配置时会提示重置服务未开启。不要提交密钥、备份或真实账本。
6. Vercel 构建先运行 `node scripts/check-database.mjs` 做只读检查。未通过时构建中止，避免发布无法登录的版本。切换前使用两个测试账号验证注册登录、保存、退出、跨设备恢复与数据隔离。

## 数据表

用户、会话和重置令牌占三张表。账户、持仓、交易、快照等通过 `portfolio_records` 按用户与记录类型保存，另有版本表及同步日志。行情、港币汇率和全站 AI 月度用量各占一张表。AI 用量表不保存完整问答。
