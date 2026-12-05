# 存储与文件传输 SDK

> 更新时间：2026-12-05

SubApp 在自己的 Worker、D1 和私有对象桶中实现文件业务。AuthCenter 校验 App 服务权限和用户 audience。Billing 接收文件元数据并处理配额预留、确认、释放和使用量。文件上传和下载由 SubApp 或对象存储端点直接处理。

## 软件包和本地安装

`@aryuki-dev/storage-sdk` 提供 Worker 路由、R2 与 S3 Adapter 和 App D1 migration。`@aryuki-dev/transfer-client` 提供浏览器上传进度、续传和流式下载。`@aryuki-dev/storage-vue` 是可选的队列组件。三者配合版本 1 的存储协议和同一构建批次的 Shared Types、Auth SDK、Billing SDK。

在 BillingCenter 工作区运行 `npm install`、`npm run build`、`npm test`、`npm run pack` 和 `npm run verify:install`。`artifacts/` 中生成各包的 tarball 和类型声明。在隔离消费项目中安装同批次的依赖和所用的存储包。所有者决定 registry、版本和发布范围并负责正式发布。手工发布前核对 tarball 文件清单和精确依赖。升级已部署 App 时更新锁文件、运行本地和隔离联调，再重新构建 App。

## 使用独立资源接入

1. 在 AuthCenter 登记 App、正式回调与 V2 服务凭据，再添加 `storage:meter` 对应的 App 存储能力和 Billing `policy_id`。管理员接入检查记录声明、应用状态和 Billing 同步证据。
2. 在 Billing 创建对应策略和账户容量权益。只允许小文件的 App 可设 20 MiB 上限并禁用分片。支持大文件的 App 可配置 3 GiB 上限及 16 MiB 分片。每个 App 的业务限制可以更严。
3. 为各 App 绑定独立 D1、私有 R2 和 Auth/Billing Service Bindings，应用 Storage SDK 的 migration。调用 `createStorageHandler` 时提供 App 会话校验和对象 ACL。示例以 App audience 的令牌验证 Owner。浏览器入口可使用 App 自身的 BFF Cookie 和 CSRF 防护。服务凭据留在 Worker Secret。
4. Client 访问 App 同源 `/v1/storage`。用 `new TransferClient(location.origin, {persistence: new IndexedDbTransfers(namespace)})` 后调用 `restore()` 恢复会话元数据。为每个 App 用户使用独立命名空间。恢复上传时选择同一份文件。Vue 可使用 `StorageUploader` 和 `@aryuki-dev/storage-vue/style.css` 显示队列。

## 调试、故障恢复和迁移

重试时重用 `Idempotency-Key`。同一操作更换载荷返回 409。遇到 `storage_quota_exceeded` 时检查共享账户配额。完成对象前核对可信存储的实际大小、ETag 和版本。`commit_pending` 保留隔离键和同一个 Billing 操作，重试确认后再发布。App Scheduled handler 运行 `reconcilePrivateStorage`，并查看分片初始化未知、待确认及删除失败记录。

R2 Binding 支持代理上传及 Range 下载。App 在验证供应商会校验所签长度、条件写及 CORS 后启用 S3 直传。多分片共享同一 Bucket、键和上传 ID。跨操作通道切换取决于 Adapter 支持。核验 ESA 的 CORS、HEAD、Range、超时和标签，再按区域选择路径。

迁移历史对象时保留 App、Owner、逻辑文件 ID 和版本，按对账快照映射到一次计量。停用新增上传时保留已授权用户的下载和删除，并核对未完成会话和清理任务。
