# SDK 发布与 SubApp 接入

## App 版本与迁移

新 App 在「Applications → Register a V2 App」注册。填写精确 HTTPS 回调、商业类型、资源计量、自定义商品需求和适用的 Billing 存储策略。通过 Worker Secrets 保管独立服务凭据。V2 接入使用授权码、PKCE S256、app:session，以及在启用存储时使用 storage:meter。

历史 App 保持 Legacy。先升级 SubApp 的 SDK、回调、服务端续签和 Billing 接入，运行 App Integration Check，再选择 **Convert to V2** 并核对影响。诊断检查不影响部署。Pending 表示 Billing 尚未确认，旧授权和计量仍然生效。修正依赖后用 **Retry Billing sync** 重试原操作。Applied 后无法恢复 Legacy 身份，仍可编辑配置或回滚兼容的 SubApp 代码。

原 App ID、用户 UUID、历史权限记录与已验证的永久权益保留。历史启用记录不能作为付款凭证。切换后由 Billing 决定商业授权和用量。逐个验证普通用户、历史买断用户、会话撤销和后台续签后，再移除旧接入。

## 已发布的软件包

Auth SDK 0.1.0-alpha.2 提供 App 范围撤销、服务身份、scope 和 App 访问检查。Billing 的 Checkout 与 Portal 由 Billing 同源浏览器上的 BillingBrowserClient 调用。SubApp 后端使用 attachment 方法。

Auth、Billing、Storage 为 **0.1.0-alpha.2**，其余四个包为 **0.1.0-alpha.1**，发布到 GitHub Packages 的 `aryuki-dev` 组织，安装需要该包的读取权限。Registry 使用 `https://npm.pkg.github.com`，发布标签为 `alpha`。Alpha 版本以精确版本安装。

| 软件包 | 使用场景 | Aryuki 依赖 |
| --- | --- | --- |
| [@aryuki-dev/shared-types](https://github.com/orgs/aryuki-dev/packages/npm/package/shared-types) | HTTP、Service Binding、错误类型、会话和存储协议 | 无 |
| [@aryuki-dev/auth-sdk](https://github.com/orgs/aryuki-dev/packages/npm/package/auth-sdk) | 服务端登录授权、PKCE、续签、撤销、旧版 Test Access | shared-types |
| [@aryuki-dev/billing-sdk](https://github.com/orgs/aryuki-dev/packages/npm/package/billing-sdk) | 用户用量、权益、存储策略与计量、结账和 Portal | shared-types |
| [@aryuki-dev/ai-sdk](https://github.com/orgs/aryuki-dev/packages/npm/package/ai-sdk) | AI 非流式生成和 SSE | shared-types |
| [@aryuki-dev/storage-sdk](https://github.com/orgs/aryuki-dev/packages/npm/package/storage-sdk) | SubApp 文件会话、R2 Binding 和 S3 Adapter | shared-types、billing-sdk |
| [@aryuki-dev/transfer-client](https://github.com/orgs/aryuki-dev/packages/npm/package/transfer-client) | 浏览器的上传、暂停、恢复、取消与分片进度 | shared-types |
| [@aryuki-dev/storage-vue](https://github.com/orgs/aryuki-dev/packages/npm/package/storage-vue) | Vue 上传队列、控制器和样式 | Vue 3.5 peer |

## 安装

项目的 `.npmrc` 只包含以下 scope 映射。个人开发可使用 `npm login --scope=@aryuki-dev --auth-type=legacy --registry=https://npm.pkg.github.com` 交互登录。将 GitHub 用户名与对组织包有访问权限的经典 PAT 输入提示框，安装使用 `read:packages`。组织启用 SAML SSO 时，先授权 PAT 访问该组织。

```ini
@aryuki-dev:registry=https://npm.pkg.github.com
```

环境变量方式可在本机用户级 `.npmrc` 或 Cloudflare Builds 的项目 `.npmrc` 加入以下配置。文件内容只使用环境变量引用。

```ini
@aryuki-dev:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${GITHUB_PACKAGES_TOKEN}
```

**PowerShell**

```powershell
npm.cmd whoami --registry=https://npm.pkg.github.com
npm.cmd install --save-exact @aryuki-dev/shared-types@0.1.0-alpha.1 @aryuki-dev/auth-sdk@0.1.0-alpha.2 @aryuki-dev/billing-sdk@0.1.0-alpha.2
```

**Git Bash**

```bash
npm whoami --registry=https://npm.pkg.github.com
npm install --save-exact @aryuki-dev/shared-types@0.1.0-alpha.1 @aryuki-dev/auth-sdk@0.1.0-alpha.2 @aryuki-dev/billing-sdk@0.1.0-alpha.2
```

**Cloudflare Workers Builds** 在 Builds 的环境变量与 Secrets 中添加 `GITHUB_PACKAGES_TOKEN`，值为有包读取权限的 `<READ_PACKAGES_PAT>`。使用含变量引用的项目 `.npmrc`、提交 lockfile，并用 npm 的常规依赖安装。该凭证只供构建器访问包。运行时的 App 服务凭据通过 Workers Secrets 注入。

## API 与错误

两种 transport 均接受 `RequestOptions`，包括可选 `accessToken`、`serviceToken`、`requestId`、`idempotencyKey` 和 `signal`。浏览器只持有自己的会话 Cookie。App BFF 保存 App 服务凭据和 refresh token。

| SDK | 调用和返回 |
| --- | --- |
| Auth | `authorizeUrl(origin,{redirectUri,state,challenge}) → URL`；`exchange({code,verifier,redirectUri},options)` 与 `refresh(refreshToken,requestId,options) → SessionGrant`；`verifyUserToken(options,'storage:meter')` 返回 `active/sub/client_id/sid/storage?`；`getAppConfig(options)` 返回 `app_id/scopes/storage`；`revoke({scope},options)`；`exchangeTestAccess({name,secret,targetSubapp?},options)` 及 `verifyLegacy(token, options)` |
| Billing | `usage(options) → UsageSummary`；`entitlements(options) → {items}`；`listModels(options,capability?) → {items}`；`storagePolicy(appId,options) → StoragePolicy`；`reserveAttachment`、`commitAttachment`、`renewAttachment`、`releaseAttachment`、`storageReservation`、`storageBreakdown` 处理存储生命周期与用量；`BillingBrowserClient.checkout({price_code,quantity,operation_id},signal?) → {order_id,url}`；`BillingBrowserClient.portal(signal?) → {url}`。两者均要求 Billing 同源 Cookie |
| AI | `generate({input,model_code?,operation_id},options) → {request_id,text}`；`stream(input,options) → AsyncGenerator<AiEvent>`，事件为 `start`、`delta`、`error` 或 `end` |
| Storage | `createStorageHandler({appId,db,adapter,billing,authenticate})` 在 SubApp Worker 处理文件会话；`R2BindingAdapter`、`S3CompatibleAdapter` 对象后端；`TransferClient(options)` 管理传输，`IndexedDbTransfers` 保存恢复元数据；`StorageUploader` 通过 `UploadController` 接入，并导入 `@aryuki-dev/storage-vue/style.css` |

类型声明随包发布。请区分客户端提供的方法与环境已开放的能力。支付、Portal、AI、通用 Meter 和 Reset Card 依赖各环境的配置与实际服务端路由。

`ApiError` 保留 `status/code/requestId/retryable/retryAfter`。认证类错误包括 `invalid_client`、`invalid_grant`、`invalid_redirect`、`authentication_required`；权益与数据包括 `APP_ACCESS_DENIED`、`STORAGE_ACCESS_DENIED`、`STORAGE_QUOTA_EXCEEDED`、`FILE_TOO_LARGE`、`UPLOAD_SESSION_EXPIRED`、`RESERVATION_EXPIRED`、`IDEMPOTENCY_CONFLICT`；服务不可用包括 `portal_unavailable` 和 `BILLING_UNAVAILABLE`。401 需重新认证，403 需补授权，409 需检查同一操作 ID 的载荷与资源状态，429/503 基于响应的重试提示处理。未知错误保留业务码，不推断成功。

## 新 SubApp 的接入顺序

1. 在 Auth App Registry 登记 App ID、两站明确的 HTTPS 回调、允许的 App 用户及功能范围。为 BFF 配置独立的 App 服务凭据，精确匹配 callback 和 audience。
2. 用随机 state、PKCE verifier/challenge 启动浏览器授权。回调校验 state 后在 BFF 兑换 code，令牌保存在服务端，浏览器使用 host-only、Secure、HttpOnly 会话 Cookie。
3. BFF 接近过期时用同一 refresh 操作 ID 收敛并发。撤销要清理本地会话并调用 Auth。HTTP transport 绑定对应公开 origin。Worker Binding 对 Auth 使用 `https://accounts.aryuki.com` 作为服务请求 origin。Billing App 内部访问需使用对应接口要求的 origin。
4. 商业 App 和 PP 存储 App 先确认 Billing Registry、权益或 policy 版本。文件字节写入 SubApp 桶，Billing 只接收字节计量。写请求持久化业务操作 ID，验证对象后才提交计量与文件可见状态。
5. 管理员同源执行 `POST /admin/apps/{id}/integration-check`，`GET` 查询最近报告。Billing 内部 `GET /v1/internal/apps/{id}/catalog-status` 由绑定返回 Registry/策略版本和状态，凭据只在服务端使用。报告状态包含 `pass/warn/fail/unknown/not_applicable`。报告供复核，流程没有自动部署拦截。

## 可运行的双 Transport 示例

安装 shared-types、auth-sdk、billing-sdk 后保存为 `example.mjs`，运行 `node example.mjs`。示例使用本地合成响应。

```js
import assert from 'node:assert/strict';
import { HttpTransport, ServiceBindingTransport } from '@aryuki-dev/shared-types';
import { AuthClient } from '@aryuki-dev/auth-sdk';
import { BillingClient } from '@aryuki-dev/billing-sdk';

async function fetchFixture(request) {
  const { pathname } = new URL(request.url);
  if (pathname === '/v2/auth/token') return Response.json({
    access_token: 'fixture-access', refresh_token: 'fixture-refresh',
    token_type: 'Bearer', expires_in: 900,
  });
  if (pathname === '/v1/me/entitlements' && request.headers.get('authorization') === 'Bearer fixture-access') {
    return Response.json({ items: [{ app_id: 'demo', access: true }] });
  }
  return Response.json({ code: 'not_found' }, { status: 404 });
}
for (const transport of [
  new HttpTransport('https://fixture.example.invalid', fetchFixture),
  new ServiceBindingTransport({ fetch: fetchFixture }),
]) {
  const grant = await new AuthClient(transport, 'demo').exchange(
    { code: 'fixture-code', verifier: 'fixture-verifier', redirectUri: 'https://app.example.invalid/callback' },
    { serviceToken: 'fixture-service' },
  );
  const { items } = await new BillingClient(transport).entitlements({ accessToken: grant.access_token });
  assert.equal(items[0].access, true);
}
console.log('Both transports passed');
```

## 版本更新与后续发布

安装同一代的依赖组合，查阅发布版本与变更记录，先验证现有持久化会话和幂等恢复的兼容性。兼容修复提升补丁版本，对外可见的兼容功能提升次版本，破坏性变更升级主版本。已发布版本保留。后续发布需明确授权。用组织具备写权限的认证，在 BillingCenter 执行构建、测试、打包内容审计和独立安装，按 shared-types → auth/billing/AI → storage/transfer/Vue 的实际依赖顺序发布。用 `npm publish ./artifacts/<tarball>.tgz --registry=https://npm.pkg.github.com --access=restricted --tag=alpha` 发布当前 Alpha 系列，并重新执行 registry 安装测试。
## Billing 跳转、回调与 App 版本

账单、订阅、用量及权益入口统一使用 `https://billing.aryuki.com/user`，或使用已登记的 `view=usage`、`view=subscriptions`、`view=transactions`、`view=apps`、`view=storage` 等工作台目标。Billing 通过自己的权限记录鉴别管理员，管理员进入 `/dash`，个人进入 `/user/{uuid}`。公开品牌链接与商城使用 `/` 和 `/store`。

新 App 在 AuthCenter AdminDash 直接登记为 V2。可编辑 Display Name，创建后的 App ID 保持固定。在 App Configuration 中为每个环境登记精确的 HTTPS 回调。已有 Legacy App 保持旧机制，完成代码适配后可预览并确认单向转换。Billing 确认后切换计量权威。若同步暂停，修正配置后重试同一转换。纯诊断 Integration Check 不影响 App 部署。

AI 与存储统计只展示已启用的能力，数据从 Billing 读取。普通用户在 AuthCenter 和 Billing 顶部可查看相同通知，Billing 使用 AuthCenter 的当前账号资料和头像。
