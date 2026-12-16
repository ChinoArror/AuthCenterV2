// MCP authorization policy: pure functions shared by the authorization server routes and tests.
// Design: design/mcp-authorization (05 architecture, 06 scopes, 09 manifests, 10 lifecycle, 15 Billing).

export const DAY = 86400;

export type Risk = 'low' | 'medium' | 'high' | 'critical';
export type Classification = 'read' | 'mutate' | 'consume' | 'external-effect' | 'destructive' | 'administrative';
export type Aal = 'aal1' | 'aal2';
export type Tier = 'first_party' | 'verified' | 'known_local' | 'domain' | 'unverified' | 'blocked';

export const riskRank: Record<Risk, number> = { low: 0, medium: 1, high: 2, critical: 3 };
const classRank: Record<Classification, number> = { read: 0, mutate: 1, consume: 2, 'external-effect': 3, destructive: 4, administrative: 5 };

/** Standard actions (06 §2). `write` is deliberately absent. */
export const standardActions: Record<string, { classification: Classification; risk: Risk; aal: Aal }> = {
  read: { classification: 'read', risk: 'low', aal: 'aal1' },
  create: { classification: 'mutate', risk: 'medium', aal: 'aal1' },
  update: { classification: 'mutate', risk: 'medium', aal: 'aal1' },
  execute: { classification: 'consume', risk: 'medium', aal: 'aal1' },
  share: { classification: 'external-effect', risk: 'high', aal: 'aal1' },
  delete: { classification: 'destructive', risk: 'high', aal: 'aal2' },
  admin: { classification: 'administrative', risk: 'critical', aal: 'aal2' },
};

/** Minimum risk and AAL by classification for custom actions (06 §3). */
const classMinimum: Record<Classification, { risk: Risk; aal: Aal }> = {
  read: { risk: 'low', aal: 'aal1' }, mutate: { risk: 'medium', aal: 'aal1' }, consume: { risk: 'medium', aal: 'aal1' },
  'external-effect': { risk: 'high', aal: 'aal1' }, destructive: { risk: 'high', aal: 'aal2' }, administrative: { risk: 'critical', aal: 'aal2' },
};

export const platformScopes = ['offline_access'] as const;
/** Capabilities defined by the platform; SubApps opt in through `billing_tools` and `identity_tools` and never declare them. */
export const reservedCapabilities = ['billing', 'billing_history', 'profile', 'email'] as const;
export const identityCapabilities = ['profile', 'email'] as const;

/** Consent and Connected agents group of a reserved scope: 'account' for identity scopes, 'billing' for Billing scopes. */
export function reservedGroup(def: { reserved: boolean; capability: string }): 'account' | 'billing' | null {
  if (!def.reserved) return null;
  return (identityCapabilities as readonly string[]).includes(def.capability) ? 'account' : 'billing';
}
const appIdPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const scopePattern = /^([A-Za-z0-9][A-Za-z0-9_.-]{0,99}):([a-z0-9_-]{1,32}):([a-z0-9_]{1,32})$/;
const toolNamePattern = /^[A-Za-z0-9_.-]{1,64}$/;
export const downstreamCapabilities = ['ai:generate', 'meter:report', 'storage:meter', 'billing:read'] as const;

export function parseScope(scope: string) {
  const match = scopePattern.exec(scope);
  return match ? { app: match[1], capability: match[2], action: match[3] } : null;
}

/** Canonical resource identifier (05 §5, RFC 8707): lower-case scheme/host, no default port, no fragment/query, no trailing slash. */
export function canonicalResource(value: unknown, allowLoopbackHttp = false): string | null {
  if (typeof value !== 'string' || value.length > 1024 || !URL.canParse(value)) return null;
  const url = new URL(value);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(allowLoopbackHttp && url.protocol === 'http:' && loopback)) return null;
  if (url.username || url.password || url.hash || url.search) return null;
  const path = url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '');
  return `${url.protocol}//${url.host.toLowerCase()}${path}`;
}

export function isLoopback(uri: string) {
  try {
    const url = new URL(uri);
    return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  } catch { return false; }
}

/** Exact redirect match, except the port of loopback redirects (RFC 8252 §7.3; localhost also port-agnostic for Claude Code). */
export function redirectMatches(registered: string, requested: string) {
  if (registered === requested) return true;
  if (!isLoopback(registered) || !isLoopback(requested)) return false;
  const a = new URL(registered); const b = new URL(requested);
  return a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search && !b.hash && !b.username && !b.password;
}

export function validRedirectUri(uri: unknown): uri is string {
  if (typeof uri !== 'string' || uri.length > 1024 || !URL.canParse(uri)) return false;
  const url = new URL(uri);
  if (url.hash || url.username || url.password || uri.includes('*')) return false;
  return url.protocol === 'https:' || isLoopback(uri);
}

// ---------------------------------------------------------------------------------------------------------------------
// Trust tiers (05 §6.2, decision D11): informational for local clients, never a refusal on its own.

export type KnownClient = { client_id: string; vendor_name: string; product_name: string; client_kind: 'hosted' | 'local';
  official_redirect_hosts_json: string; distribution_url: string | null; reauth_text_json: string; status: string };

export function trustTier(input: { registration: string; trust_override: string | null; redirect: string; known: KnownClient | null }): Tier {
  if (input.trust_override === 'blocked') return 'blocked';
  if (input.trust_override === 'first_party' || input.registration === 'pre') return 'first_party';
  const loopback = isLoopback(input.redirect);
  if (input.known && input.known.status === 'active') {
    if (loopback) return 'known_local';
    const hosts: string[] = safeJson(input.known.official_redirect_hosts_json, []);
    return hosts.includes(new URL(input.redirect).hostname) ? 'verified' : 'unverified';
  }
  if (input.registration === 'cimd' && !loopback) return 'domain';
  return 'unverified';
}

/** Whether a client tier may receive a scope of this risk (05 §6.2). */
export function tierAllowsRisk(tier: Tier, risk: Risk, resource: { allow_critical_local?: number }) {
  if (tier === 'blocked') return false;
  if (risk === 'critical') return tier === 'first_party' || tier === 'verified' || (tier === 'known_local' && resource.allow_critical_local === 1);
  if (risk === 'high') return tier !== 'unverified';
  return true;
}

export function needsSourceNotice(tier: Tier) { return tier === 'known_local' || tier === 'unverified'; }

// ---------------------------------------------------------------------------------------------------------------------
// Manifests (09 §3-4, 06 §4-7, 15 §4.1).

export type ScopeDef = { name: string; major: number; capability: string; action: string; classification: Classification;
  data_class: 'public' | 'private'; risk: Risk; requires_aal: Aal; requires_role: string | null; implies: string[];
  downstream: string[]; initial: boolean; status: 'active' | 'deprecated' | 'retired'; reserved: boolean;
  text: Record<string, { title: string; description: string }> };
export type ToolDef = { name: string; title: string; required: { all?: string[]; any_of?: string[][] };
  annotations: Record<string, boolean>; status_check: 'none' | 'cached' | 'sync'; downstream: string[] };
export type Manifest = { manifest_version: 1; app_id: string; resource: string; scopes: ScopeDef[]; tools: ToolDef[];
  actions: Record<string, { classification: Classification; risk: Risk; requires_aal: Aal }>; billing_tools: string[]; identity_tools?: string[] };

const texts = (value: any, max: [number, number], keys: [string, string] = ['title', 'description']) => {
  if (!value || typeof value !== 'object') return null;
  const out: Record<string, any> = {};
  for (const lang of ['en', 'ja']) {
    const item = value[lang];
    if (!item || typeof item[keys[0]] !== 'string' || typeof item[keys[1]] !== 'string') return null;
    const [a, b] = [item[keys[0]].trim(), item[keys[1]].trim()];
    if (!a || a.length > max[0] || b.length > max[1] || /https?:|<|>/i.test(a + b)) return null;
    out[lang] = { [keys[0]]: a, [keys[1]]: b };
  }
  return out;
};

/** Platform-defined reserved Billing scopes (15 §4.1). Text and risk are fixed; SubApps only opt in. */
export function reservedBillingScopes(appId: string, include: string[]): ScopeDef[] {
  const base = { major: 1, classification: 'read' as const, data_class: 'private' as const, risk: 'medium' as const, requires_aal: 'aal1' as const,
    requires_role: null, implies: [], downstream: ['billing:read'], initial: false, status: 'active' as const, reserved: true, action: 'read' };
  const defs: ScopeDef[] = [];
  if (include.includes('status')) defs.push({ ...base, name: `${appId}:billing:read`, capability: 'billing', text: {
    en: { title: 'View Billing status for this App', description: 'Read-only: your access, plan status, meters, storage and AI allowance percentages for this App. Cannot buy, pay, change plans or manage Billing.' },
    ja: { title: 'このアプリの請求状況を表示', description: '読み取り専用: このアプリの利用権、プラン状態、メーター、ストレージ、AI 利用枠の割合。購入・支払い・プラン変更・請求管理はできません。' } } });
  if (include.includes('usage_history')) defs.push({ ...base, name: `${appId}:billing_history:read`, capability: 'billing_history', text: {
    en: { title: 'View usage history for this App', description: 'Read-only: usage history of this App for your account. AI usage is shown as request counts only.' },
    ja: { title: 'このアプリの利用履歴を表示', description: '読み取り専用: このアカウントでのこのアプリの利用履歴。AI 利用はリクエスト数のみ表示されます。' } } });
  return defs;
}

/**
 * Platform-defined identity scopes. Text and risk are fixed; SubApps only opt in with `identity_tools`.
 * Each is independent: profile never implies email and email never implies profile.
 */
export function reservedIdentityScopes(appId: string, include: string[]): ScopeDef[] {
  const base = { major: 1, classification: 'read' as const, data_class: 'private' as const, risk: 'medium' as const, requires_aal: 'aal1' as const,
    requires_role: null, implies: [], downstream: [], initial: false, status: 'active' as const, reserved: true, action: 'read' };
  const defs: ScopeDef[] = [];
  if (include.includes('profile')) defs.push({ ...base, name: `${appId}:profile:read`, capability: 'profile', text: {
    en: { title: 'View your profile', description: 'Your account ID, username, full name and profile picture. Does not include your email address.' },
    ja: { title: 'プロフィールを表示', description: 'アカウント ID、ユーザー名、氏名、プロフィール画像。メールアドレスは含まれません。' } } });
  if (include.includes('email')) defs.push({ ...base, name: `${appId}:email:read`, capability: 'email', text: {
    en: { title: 'View your email address', description: 'Your current email address and whether it is verified. Does not include your profile.' },
    ja: { title: 'メールアドレスを表示', description: '現在のメールアドレスと、確認済みかどうか。プロフィールは含まれません。' } } });
  return defs;
}

/** Downstream capabilities an App may receive, derived from its applied registry configuration. */
export function allowedDownstream(config: { resource_meters?: string[] } | null) {
  const meters = config?.resource_meters ?? [];
  const out = new Set<string>(['billing:read']);
  if (meters.includes('ai')) out.add('ai:generate');
  if (meters.some(m => ['agent', 'compute', 'items', 'custom'].includes(m))) out.add('meter:report');
  if (meters.includes('storage')) out.add('storage:meter');
  return out;
}

export type ValidationResult = { errors: string[]; warnings: string[]; manifest: Manifest | null; diff: Record<string, string[]> };

/** Validates a submitted manifest against the App, the registry and the previously active revision (09 §4). */
export function validateManifest(raw: any, ctx: { appId: string; resource: string; downstream: Set<string>; previous: Manifest | null; billingApp?: boolean }): ValidationResult {
  const errors: string[] = []; const warnings: string[] = [];
  const fail = (code: string) => { errors.push(code); };
  if (!raw || typeof raw !== 'object' || raw.manifest_version !== 1) return { errors: ['invalid_manifest_version'], warnings, manifest: null, diff: {} };
  if (raw.app_id !== ctx.appId) fail('app_id_mismatch');
  if (canonicalResource(raw.resource, true) !== ctx.resource) fail('resource_mismatch');
  const actions: Manifest['actions'] = {};
  for (const action of Array.isArray(raw.actions) ? raw.actions : []) {
    const name = action?.name;
    if (typeof name !== 'string' || !/^[a-z0-9_]{1,32}$/.test(name)) { fail('invalid_custom_action'); continue; }
    if (standardActions[name]) { fail('custom_action_shadows_standard:' + name); continue; }
    if (!(action.classification in classRank)) { fail('custom_action_classification_required:' + name); continue; }
    const min = classMinimum[action.classification as Classification];
    const risk = (action.risk ?? min.risk) as Risk; const aal = (action.requires_aal ?? min.aal) as Aal;
    if (!(risk in riskRank) || riskRank[risk] < riskRank[min.risk]) fail('custom_action_risk_below_minimum:' + name);
    if (aal !== 'aal1' && aal !== 'aal2' || (min.aal === 'aal2' && aal !== 'aal2')) fail('custom_action_aal_below_minimum:' + name);
    if (!texts(action.text, [32, 200], ['verb', 'description'])) fail('custom_action_text_invalid:' + name);
    actions[name] = { classification: action.classification, risk, requires_aal: aal };
    if (!ctx.previous?.actions[name]) warnings.push('new_custom_action:' + name);
  }
  const billingTools: string[] = Array.isArray(raw.billing_tools) ? raw.billing_tools : [];
  if (billingTools.some(item => !['status', 'usage_history'].includes(item))) fail('invalid_billing_tools');
  const identityTools: string[] = Array.isArray(raw.identity_tools) ? raw.identity_tools : [];
  if (identityTools.some(item => !(identityCapabilities as readonly string[]).includes(item)) || new Set(identityTools).size !== identityTools.length) fail('invalid_identity_tools');
  const scopes: ScopeDef[] = [];
  const names = new Set<string>();
  for (const item of Array.isArray(raw.scopes) ? raw.scopes : []) {
    const parsed = typeof item?.name === 'string' ? parseScope(item.name) : null;
    if (!parsed) { fail('invalid_scope_name'); continue; }
    if (parsed.app !== ctx.appId) { fail('scope_prefix_mismatch:' + item.name); continue; }
    if ((reservedCapabilities as readonly string[]).includes(parsed.capability)) { fail('reserved_capability:' + item.name); continue; }
    if (names.has(item.name)) { fail('duplicate_scope:' + item.name); continue; }
    names.add(item.name);
    const std = standardActions[parsed.action]; const custom = actions[parsed.action];
    if (!std && !custom) { fail('unknown_action:' + item.name); continue; }
    if (ctx.billingApp && parsed.action !== 'read') { fail('billing_scopes_read_only:' + item.name); continue; }
    const classification = (std?.classification ?? custom!.classification);
    const minRisk = std ? (parsed.action === 'read' && item.data_class === 'private' ? 'medium' : std.risk) : custom!.risk;
    const minAal = std?.aal ?? custom!.requires_aal;
    const risk = (item.risk ?? minRisk) as Risk; const aal = (item.requires_aal ?? minAal) as Aal;
    if (!(risk in riskRank) || riskRank[risk] < riskRank[minRisk as Risk]) fail('scope_risk_below_minimum:' + item.name);
    if ((aal !== 'aal1' && aal !== 'aal2') || (minAal === 'aal2' && aal !== 'aal2')) fail('scope_aal_below_minimum:' + item.name);
    if (!['public', 'private'].includes(item.data_class)) fail('scope_data_class_required:' + item.name);
    if (!Number.isSafeInteger(item.major ?? 1) || (item.major ?? 1) < 1) fail('scope_major_invalid:' + item.name);
    const downstream: string[] = Array.isArray(item.downstream) ? item.downstream : [];
    for (const cap of downstream) {
      if (cap === 'billing:read') fail('billing_read_reserved:' + item.name);
      else if (!ctx.downstream.has(cap)) fail('downstream_not_allowed:' + item.name + ':' + cap);
    }
    const text = texts(item.text, [60, 200]);
    if (!text) fail('scope_text_invalid:' + item.name);
    const status = item.status ?? 'active';
    if (!['active', 'deprecated', 'retired'].includes(status)) fail('scope_status_invalid:' + item.name);
    scopes.push({ name: item.name, major: item.major ?? 1, capability: parsed.capability, action: parsed.action, classification,
      data_class: item.data_class, risk, requires_aal: aal, requires_role: typeof item.requires_role === 'string' ? item.requires_role : null,
      implies: Array.isArray(item.implies) ? item.implies : [], downstream, initial: item.initial === true, status, reserved: false, text: text ?? {} });
    if (riskRank[risk] >= 2 && !ctx.previous?.scopes.some(s => s.name === item.name)) warnings.push('new_high_risk_scope:' + item.name);
  }
  scopes.push(...reservedBillingScopes(ctx.appId, billingTools), ...reservedIdentityScopes(ctx.appId, identityTools));
  const byName = new Map(scopes.map(s => [s.name, s]));
  for (const scope of scopes) for (const implied of scope.implies) {
    const target = byName.get(implied);
    if (!target || parseScope(implied)?.app !== ctx.appId || target.reserved) fail('implies_invalid:' + scope.name);
  }
  if (hasCycle(scopes)) fail('implies_cycle');
  if (!scopes.some(s => s.initial && s.status === 'active')) fail('initial_scope_required');
  if (scopes.length > 15) warnings.push('many_scopes');
  // Tools (06 §6).
  const tools: ToolDef[] = [];
  const toolNames = new Set<string>();
  for (const tool of Array.isArray(raw.tools) ? raw.tools : []) {
    if (typeof tool?.name !== 'string' || !toolNamePattern.test(tool.name) || toolNames.has(tool.name)) { fail('invalid_tool_name'); continue; }
    toolNames.add(tool.name);
    if (typeof tool.title !== 'string' || !tool.title.trim() || tool.title.length > 100) fail('tool_title_required:' + tool.name);
    const ann = tool.annotations ?? {};
    if (typeof ann.readOnlyHint !== 'boolean' || typeof ann.destructiveHint !== 'boolean') fail('tool_annotations_required:' + tool.name);
    const required = tool.required_scopes ?? {};
    const groups: string[][] = Array.isArray(required.any_of) ? required.any_of : [Array.isArray(required.all) ? required.all : []];
    if (!groups.length || groups.some(g => !Array.isArray(g) || !g.length)) { fail('tool_scopes_required:' + tool.name); continue; }
    const check = tool.status_check ?? 'none';
    if (!['none', 'cached', 'sync'].includes(check)) fail('tool_status_check_invalid:' + tool.name);
    for (const group of groups) {
      const defs = group.map(name => byName.get(name));
      if (defs.some(d => !d || d.status !== 'active')) { fail('tool_scope_unknown:' + tool.name); continue; }
      const top = Math.max(...defs.map(d => classRank[d!.classification]));
      const topRisk = Math.max(...defs.map(d => riskRank[d!.risk]));
      if (ann.readOnlyHint === true && defs.some(d => d!.classification !== 'read')) fail('read_only_tool_needs_read_scopes:' + tool.name);
      if (ann.destructiveHint === true && top < classRank.destructive) fail('destructive_tool_needs_destructive_scope:' + tool.name);
      if (ann.destructiveHint === true && check !== 'sync') fail('destructive_tool_needs_sync_check:' + tool.name);
      if (ann.openWorldHint === true && top < classRank['external-effect']) fail('open_world_tool_needs_external_scope:' + tool.name);
      if (topRisk >= riskRank.high && check === 'none') fail('high_risk_tool_needs_status_check:' + tool.name);
      if (ann.readOnlyHint !== true && top === classRank.read) fail('mutating_tool_with_read_scope:' + tool.name);
      const allowedDown = new Set(defs.flatMap(d => d!.downstream));
      for (const cap of Array.isArray(tool.downstream) ? tool.downstream : []) if (!allowedDown.has(cap)) fail('tool_downstream_not_declared:' + tool.name + ':' + cap);
    }
    tools.push({ name: tool.name, title: String(tool.title || ''), required: Array.isArray(required.any_of) ? { any_of: groups } : { all: groups[0] },
      annotations: ann, status_check: check, downstream: Array.isArray(tool.downstream) ? tool.downstream : [] });
  }
  if (/delete|remove|destroy|purge/i.test([...toolNames].join(' '))) {
    for (const tool of tools) if (/delete|remove|destroy|purge/i.test(tool.name) && tool.annotations.destructiveHint !== true) warnings.push('tool_name_suggests_destructive:' + tool.name);
  }
  const manifest: Manifest = { manifest_version: 1, app_id: ctx.appId, resource: ctx.resource, scopes, tools, actions, billing_tools: billingTools,
    ...(identityTools.length ? { identity_tools: identityTools } : {}) };
  const diff = diffManifests(ctx.previous, manifest);
  for (const name of diff.material_without_major) fail('material_change_requires_major:' + name);
  for (const name of diff.removed) fail('scope_removed_without_retire:' + name);
  for (const name of diff.major_decreased) fail('scope_major_decreased:' + name);
  return { errors, warnings, manifest: errors.length ? null : manifest, diff };
}

function hasCycle(scopes: ScopeDef[]) {
  const map = new Map(scopes.map(s => [s.name, s.implies]));
  const state = new Map<string, number>();
  const visit = (name: string): boolean => {
    if (state.get(name) === 1) return true;
    if (state.get(name) === 2) return false;
    state.set(name, 1);
    for (const next of map.get(name) ?? []) if (visit(next)) return true;
    state.set(name, 2);
    return false;
  };
  return scopes.some(s => visit(s.name));
}

/** Classifies changes between revisions (06 §7). A material change must raise `major`. */
export function diffManifests(previous: Manifest | null, next: Manifest) {
  const out = { added: [] as string[], removed: [] as string[], material: [] as string[], material_without_major: [] as string[],
    major_decreased: [] as string[], compatible: [] as string[], tools_added: [] as string[], tools_removed: [] as string[] };
  if (!previous) { out.added = next.scopes.map(s => s.name); out.tools_added = next.tools.map(t => t.name); return out; }
  const prev = new Map(previous.scopes.map(s => [s.name, s]));
  for (const scope of next.scopes) {
    const old = prev.get(scope.name);
    if (!old) { out.added.push(scope.name); continue; }
    if (scope.major < old.major) { out.major_decreased.push(scope.name); continue; }
    const material = riskRank[scope.risk] > riskRank[old.risk] || (scope.requires_aal === 'aal2' && old.requires_aal !== 'aal2')
      || (scope.data_class === 'private' && old.data_class === 'public') || scope.implies.some(i => !old.implies.includes(i))
      || scope.downstream.some(d => !old.downstream.includes(d)) || (scope.requires_role ?? '') !== (old.requires_role ?? '') && !!scope.requires_role;
    if (material) { out.material.push(scope.name); if (scope.major === old.major) out.material_without_major.push(scope.name); }
    else out.compatible.push(scope.name);
  }
  for (const old of previous.scopes) if (!next.scopes.some(s => s.name === old.name) && old.status !== 'retired' && !old.reserved) out.removed.push(old.name);
  for (const tool of next.tools) if (!previous.tools.some(t => t.name === tool.name)) out.tools_added.push(tool.name);
  for (const tool of previous.tools) if (!next.tools.some(t => t.name === tool.name)) out.tools_removed.push(tool.name);
  return out;
}

/** Scopes implied transitively by a set of granted scopes. */
export function expandImplied(granted: string[], manifest: Manifest) {
  const byName = new Map(manifest.scopes.map(s => [s.name, s]));
  const out = new Set(granted);
  const queue = [...granted];
  while (queue.length) for (const next of byName.get(queue.pop()!)?.implies ?? []) if (!out.has(next)) { out.add(next); queue.push(next); }
  return [...out];
}

// ---------------------------------------------------------------------------------------------------------------------
// Lifetimes (10 §2-4, decisions D7 and D12).

export type Policy = { access_ttl: number; std_idle: number; std_max: number; high_idle: number; high_max: number; manual_max: number;
  replay_window: number; consent_reuse: number; version: number };
export const policyLimits = { access_ttl: [300, 2400], std_idle: [DAY, 90 * DAY], std_max: [DAY, 365 * DAY], high_idle: [DAY, 14 * DAY],
  high_max: [DAY, 90 * DAY], manual_max: [DAY, 90 * DAY], replay_window: [0, 10800], consent_reuse: [0, 365 * DAY] } as const;

export function validPolicy(input: any): boolean {
  return input && Object.entries(policyLimits).every(([key, [min, max]]) => Number.isSafeInteger(input[key]) && input[key] >= min && input[key] <= max)
    && input.std_idle <= input.std_max && input.high_idle <= input.high_max && input.high_max <= input.std_max;
}

/** Late activity reports are accepted for 48 h; idle deadlines get a 24 h grace for them (10 §2). */
export const IDLE_GRACE = DAY;

export const durationOptions = ['default', 'P1D', 'P7D', 'P30D', 'P90D', 'P365D'] as const;
export function durationSeconds(choice: string, policy: Policy, now: number): number | null {
  if (choice === 'default') return policy.std_max;
  const match = /^P(\d{1,3})D$/.exec(choice);
  if (match) { const seconds = Number(match[1]) * DAY; return seconds >= DAY && seconds <= policy.std_max ? seconds : null; }
  const until = /^until:(\d{10})$/.exec(choice);
  if (until) { const seconds = Number(until[1]) - now; return seconds >= 3600 && seconds <= policy.std_max ? seconds : null; }
  return null;
}

export type GrantRow = { status: string; authorized_expires_at: number; idle_timeout: number; high_idle_timeout: number;
  last_meaningful_activity_at: number };
export type GrantScopeRow = { scope: string; consented_major: number; high_risk: number; expires_at: number; state: string };

/**
 * Evaluates a grant at `now`: which scopes are usable, and which change state. Inactivity is measured on meaningful
 * activity across the whole grant (refresh excluded); high-risk scopes lapse after the high-risk inactivity timeout and
 * expire at their own absolute expiry; scopes whose definition gained a major version need re-consent.
 */
export function evaluateGrant(grant: GrantRow, scopes: GrantScopeRow[], manifest: Manifest | null, now: number) {
  const changes: Array<{ scope: string; state: string }> = [];
  if (grant.status !== 'active' && grant.status !== 'suspended') return { usable: false, reason: grant.status, active: [] as string[], changes, exp: 0 };
  if (now >= grant.authorized_expires_at) return { usable: false, reason: 'expired', active: [], changes, exp: 0 };
  if (now >= grant.last_meaningful_activity_at + grant.idle_timeout + IDLE_GRACE) return { usable: false, reason: 'idle', active: [], changes, exp: 0 };
  const defs = new Map((manifest?.scopes ?? []).map(s => [s.name, s]));
  const highLapsed = now >= grant.last_meaningful_activity_at + grant.high_idle_timeout + IDLE_GRACE;
  const active: string[] = [];
  let exp = grant.authorized_expires_at;
  for (const row of scopes) {
    if (row.state !== 'active') continue;
    const def = defs.get(row.scope);
    if (!def || def.status === 'retired') { changes.push({ scope: row.scope, state: 'removed' }); continue; }
    if (def.major > row.consented_major) { changes.push({ scope: row.scope, state: 'needs_reconsent' }); continue; }
    if (now >= row.expires_at) { changes.push({ scope: row.scope, state: 'expired' }); continue; }
    if (row.high_risk && highLapsed) { changes.push({ scope: row.scope, state: 'lapsed_idle' }); continue; }
    active.push(row.scope);
    exp = Math.min(exp, row.expires_at);
  }
  return { usable: active.length > 0, reason: active.length ? null : 'no_active_scopes', active, changes, exp };
}

/** Expiry of a scope granted at `now` (10 §3): high-risk scopes have an independent absolute limit. */
export function scopeExpiry(highRisk: boolean, grantExpiry: number, policy: Policy, now: number) {
  return highRisk ? Math.min(grantExpiry, now + policy.high_max) : grantExpiry;
}

export function safeJson<T>(value: unknown, fallback: T): T {
  try { return typeof value === 'string' ? JSON.parse(value) as T : fallback; } catch { return fallback; }
}
