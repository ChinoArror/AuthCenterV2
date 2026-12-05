# 测试身份适配指南

主文档位置：

[developer-guides/en/test-identity-integration.md](../developer-guides/en/test-identity-integration.md)

该文档说明 Test Identity 的 JWT 字段、`data_scope` 权限模型、旧 subapp 兼容策略、新 subapp 中间件适配方式，以及 API 使用量上报方法。

## V2.4 compatibility note

The existing Test Access CLI exchange and Preview paths are compatibility interfaces. CLI returns login_url and remains available when Preview is off. Limits retain null / zero / positive values. Billing test usage and App-scoped V2 grants are separate rollout items. Use a synthetic identity and avoid putting credentials in examples or logs.
