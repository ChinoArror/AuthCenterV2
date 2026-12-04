# AuthCenter V2 域名兼容与迁移演练

旧版 `https://account.aryuki.com` 由所有者指定。新版公开 Web/OAuth 为 `https://accounts.aryuki.com`、`https://accounts.aryuki.cn`。Billing 对应 `https://billing.aryuki.com`、`https://billing.aryuki.cn`。旧 worker 临时地址不参与新版默认配置。一次匿名 HEAD 到旧 host 观察到 301 指向 plural host，需所有者或运维在实际控制台确认旧入口是否已对有效业务请求独立服务，不能据此宣称切换就绪。

| 依赖 | 源码锚点及影响 | 验收 |
|---|---|---|
| SubApp | `src/appCallback.ts` 严格检查 callback origin/path；Kenfil `wrangler.jsonc` 的默认 SSO 是 plural。 | 每个 App 记录旧 issuer/authorize/verify/quota、callback、logout 策略、是否允许 .cn；切换四端点为一组。Passkey 和 API token 需分开验收。 |
| OAuth | `src/oauthFlow.ts:57–69,226–263,321–323` 从受信 origin 构造 callback，state 与发起域绑定。 | Google 精确配置 `/api/google/callback`，GitHub 根据所用 OAuth 应用的 redirect 限制为各部署域选择兼容注册方案；同域发起/回调。不得转发已有 OAuth code/state 到另一个 host。 |
| Cookie 与 Passkey | `src/index.ts:146–167,2137,2177,2292,2316`。host-only Cookie 和依 RP ID 绑定的通行密钥不会因域名改名自动迁移。 | 新版签发键和 host-only Cookie，重登一次；Passkey 核对实际 RP/原始地址，不满足则重绑，保留稳定的邮箱或 OAuth 恢复路径。 |
| 邮件 | `src/emailAuthFeature.ts:51` 优先 `PUBLIC_BASE_URL`，OAuth 也发送 action URL。 | 核对所有模板、已签发 token 归属与过期、域名与 issuer。切换前有效旧令牌由其原服务处理，否则重新发；不把 token 跨域拼接。 |
| Test Access | `src/index.ts:615,1348–1498` 构建 CLI 命令及单次登录 URL。Preview cookie 作用域 `/preview`。 | 在目标 gateway 重生成 command/URL，测试旧 CLI 的 `--auth` 可配置性、App callback、目标与过期、Preview 两态。未过期旧 URL 只由旧签发服务处理或明确告知重开。 |
| .cn 与 ESA | `src/oauthFlow.ts:57–69` 读取边缘验证标志。 | 实测 HTTPS 443、回源 Host 与 TLS SNI、覆写可信头、禁止公网伪造、私有 API 和 cookie 禁止共享缓存、SSE 和上传。CN 提示横幅可关闭和选择切换。 |

迁移顺序为清册、测试身份、OAuth/邮件/Passkey 隔离矩阵、只读 shadow、分 App 批量切换与监控。对 GET 可验证的文档路径使用明确映射；原始 POST/凭证/票据不通过全局 host 重写。验证旧 host 的实际访问及所连服务为前置门禁。旧 Worker、资源、凭证继续按所有者审批管理。新版 Auth 和 Billing 对内使用环境隔离的 Service Binding。

[Google OAuth 回调](https://developers.google.com/identity/protocols/oauth2/web-server) · [GitHub OAuth 回调](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps)
