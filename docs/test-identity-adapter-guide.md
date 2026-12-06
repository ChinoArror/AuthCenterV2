# Test identity adapter guide

See the [Test Identity integration guide](../developer-guides/en/test-identity-integration.md) for JWT fields, the `data_scope` permission model, legacy SubApp compatibility, middleware, and usage reporting.

## V2.4 compatibility note

The existing Test Access CLI exchange and Preview paths are compatibility interfaces. CLI returns login_url and remains available when Preview is off. Limits retain null / zero / positive values. Billing test usage and App-scoped V2 grants are separate rollout items. Use a synthetic identity and avoid putting credentials in examples or logs.
