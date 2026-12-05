# AuthCenter V2 环境与 Secrets Inventory

本页只记录名称、用途和阶段。所有者使用工作区的 `design/secret.txt` 填写外部配置。正式 OAuth、Turnstile 和内部密钥已注入对应 Worker，验证范围为配置名与部署结果。真实 OAuth 回跳仍需验收。`design/check-secret-inventory.ps1` 只检查配置是否填写。

| 名称 | 使用位置 | 供应、用途与缺失影响 |
|---|---|---|
| `JWT_SECRET` | `src/index.ts` | 服务端签发会话。独立分环境生成，旧签名密钥不参与迁移，旧会话允许重新登录。 |
| `PASSWORD_PEPPER` | `src/emailAuthFeature.ts` | 本地密码和部分验证令牌摘要。独立分环境生成。真实迁移用目标环境专用的新值，旧 pepper 不接入。 |
| `ADMIN_PASSWORD_SECRET` | `src/index.ts`、`src/emailAuthFeature.ts` | 隔离 fixture 可生成，正式配置避免隐式默认密码。`ADMIN_PASSWORD` 是旧代码里的回退名。 |
| `CREDENTIAL_RECOVERY_KEY_V2` | V2 预留 | 单独的恢复密文 key，当前未接入。独立授权、告知和重认证通过后注入。长期密文的 key 版本不可跟随 JWT 自动轮换。 |
| `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` 或 `GOOGLE_OAUTH_CREDENTIALS`，`GITHUB_CLIENT_ID` + `GITHUB_CLIENT_SECRET` | `src/oauthFlow.ts` | 所有者提供各环境 OAuth 应用及允许回调。公开 ID 可用配置，Secret 与整个 Google JSON 仅服务端。 |
| `TURNSTILE_SECRET_KEY`、`TURNSTILE_SITE_KEY` | `src/emailAuthFeature.ts` | 各环境独立站点，Secret 服务端，site key 可公开。缺失影响相应反滥用测试。 |
| `CF_API_TOKEN`、`CF_ACCOUNT_ID` | `src/index.ts` / Analytics Engine 读接口 | 所有者提供最小权限的分析读凭证与账号 ID。部署凭证独立，分析 token 不复用。 |
| `EMAIL` / `EMAIL_FROM`，`ANALYTICS` | Wrangler、邮件与观察模块 | 绑定与发信域由所有者按环境配置。合成 fixture 不发送外部邮件。 |
| `EMAIL_JOB_KEY` | `src/emailJobPayload.ts` | 各环境独立随机密钥，保护发送队列中的验证码及私有链接。移除旧 key 前先处理待发任务。合成测试使用独立 fixture。 |
| `AUTH_V2_SIGNING_JWK`、`AUTH_V2_SIGNING_KID`、`AUTH_V2_ISSUER` | `src/v2/authRoutes.ts` | 新 App 会话使用 ES256。私有 JWK 通过 Workers Secrets 注入，`kid` 可选。已配置正式 issuer `https://accounts.aryuki.com`，两个入口的用户 UUID 和 issuer 一致。JWKS 只发布公钥。 |
| `AUTH_V2_RECEIPT_KEY` | `src/v2/authRoutes.ts` | 独立随机密钥，保护 45 秒内可恢复的续签响应。与邮件队列、旧 JWT 和密码密钥分别管理。 |
| `AUTH_IDENTITY_EPOCH` | `src/v2/identityAuthority.ts` | 正式账号路由只在变量与 D1 当前权威 epoch 一致时开放。由批准的切换批次设置。新 D1 起始为 `shadow`。 |
| `AUTH_MFA_ENABLED`、`AUTH_MFA_SECRET` | `src/v2/mfa.ts` | 独立的 rollout 开关及环境专用随机加密密钥。启用后已登记用户在普通登录时需验证第二因素。恢复码只存摘要。保留当前密钥直到全部已登记验证器完成受控换钥。 |
| `SIGNUP_GIFTS_ENABLED`、`SIGNUP_GIFT_SERVICE_TOKEN` | `src/v2/signupGifts.ts` | Auth 与 Billing 按环境配置相同的独立内部凭证，通过 Service Binding 上报注册终态。停用新预留时仍可处理已有 outbox。 |
| `AUTH_REGISTRY_SYNC_TOKEN` | `src/v2/storageApp.ts`、`src/v2/appVersions.ts` | 每环境独立。由两个 Worker 通过 Secrets 配置相同值，供 App 版本同步、商业授权读取、存储能力同步和接入检查使用。SubApp 服务凭据独立登记。 |
| 边缘鉴权 `PROXY_ORIGIN_SECRET` | `src/oauthFlow.ts:57–69` | 旧 ESA 原始域识别读取。新版沿用受信边缘规则时按环境注入独立 Secret。 |
| 非对称签发候选名 `AUTH_SIGNING_PRIVATE_JWK` / `AUTH_SIGNING_KEY_ID` | JWT/JWKS 合约，现有源码未接入 | 按 issuer 分环境生成，私钥是 Worker Secret，公开 JWKS 仅包含公钥和 key ID。 |
| `SITE_URL`、`PUBLIC_BASE_URL`、`ENVIRONMENT`、`APP_NAME`、TTL 与注册策略；`DB`、`ASSETS`、`AVATAR_BUCKET`、未来 `BILLING` Service Binding | Wrangler 与 Auth 源码 | 公共变量、D1/R2 资源和内部绑定，这些不是 Secret，按环境单独设置。 |

`scripts/init-local-secrets.ps1` 在没有 `.dev.vars` 时生成独立本地随机值。有权限的操作员从生产秘密库向准确的 Worker 环境注入正式值。`wrangler secret put` 会部署新版本。生产前扫描仓库历史、暂存区、前端构建物和 SDK，仅记录脱敏结果。旧服务密钥轮换和旧资源删除由所有者批准。

[Cloudflare Workers Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)

## Cloudflare 部署环境

在项目目录运行 `node node_modules/wrangler/bin/wrangler.js deploy --env cloud`。cloud 对应 `auth-center-worker`，D1 使用 `auth-center-v2-db`，头像 R2 使用 `auth-center-v2-save`。国际站是 `accounts.aryuki.com`，ESA 专用回源为 `accounts-origin.aryuki.com`。引导版公开原样首页、健康检查和现有文档。使用绑定 `EMAIL`，允许发件人 `noreply@accounts.aryuki.com`。邮件本地测试使用模拟绑定。实际投递随正式登录、注册和安全通知流程验收。

## V2 应用接入

登记 `apps`、`auth_v2_clients` 和 `auth_v2_callbacks`，每条回调精确登记完整 HTTPS URL。`service_hash` 使用独立应用凭证的 SHA-256 Base64URL 摘要。Billing 的 `billing` System App 使用现有 Auth 身份，不要求先持有 Billing 商业权益。普通已登记 App 按旧授权矩阵授予 V2 会话。App BFF 使用 S256 PKCE，`POST /v2/auth/token`、`/introspect` 和 `/revoke` 使用服务端凭证。旧 CLI 和 OAuth 接入沿用各自路径。当前仅中央会话中心可以执行设备级或全部会话撤销，BFF 的撤销接口只接受 `scope: "app"`。

新 D1 在 `shadow` 时拒绝账户、密码凭证和 OAuth 关系写入。所有者批准后才由受控迁移工具进入 `importing`，此时 Worker 仍关闭账号路由。完成旧库冻结和迁移核验后，将新库切到 `v2_authoritative`，部署对应 epoch。旧库冻结必须独立验证。
