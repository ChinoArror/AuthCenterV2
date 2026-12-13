-- Directory reviewers (decision D22): a test identity may authorize MCP clients only when enabled here. Additive.
ALTER TABLE test_identities ADD COLUMN mcp_enabled INTEGER NOT NULL DEFAULT 0;
