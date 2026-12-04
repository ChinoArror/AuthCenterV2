# 测试身份适配指南

主文档位置：

[Subapp-Docs子应用配置文档/测试身份适配指南.md](../../Subapp-Docs子应用配置文档/测试身份适配指南.md)

该文档说明 Test Identity 的 JWT 字段、`data_scope` 权限模型、旧 subapp 兼容策略、新 subapp 中间件适配方式，以及 API 使用量上报方法。

## V2.4 迁移与兼容说明

旧 Test Access 继续保留允许 App、IP 和数据范围、TTL、每会话额度与 CLI。Preview off 只关闭 Preview，CLI 仍有效。CLI 返回 login_url、两个 TTL 字段与 target_subapp。额度 null、0、正数保留原值；Billing 的测试用量与真实用户权益隔离，待接入实测。
