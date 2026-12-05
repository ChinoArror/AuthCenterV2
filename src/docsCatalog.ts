export const englishDocSlugs: Record<string, string> = {
  '\u7edf\u4e00\u767b\u5f55\u4e0e\u9759\u9ed8\u7eed\u671f-2026-09-30': 'unified-login-and-silent-renewal',
  'subapp\u63a5\u5165\u6587\u68631': 'subapp-integration',
  'OAuth\u63a5\u5165\u4e0e\u5916\u90e8\u6ce8\u518c\u8bf4\u660e': 'oauth-and-external-registration',
  '\u6d4b\u8bd5\u8eab\u4efd\u9002\u914d\u6307\u5357': 'test-identity-integration',
  'api\u7528\u91cf\u9650\u5236app\u63a5\u5165\u6307\u5357': 'api-usage-limits',
  '\u63a5\u5165\u9519\u8bef\u7ecf\u9a8c\u603b\u7ed3': 'integration-troubleshooting',
  '\u5b58\u50a8\u4e0e\u6587\u4ef6\u4f20\u8f93SDK': 'storage-and-transfer-sdks',
  'SDK\u53d1\u5e03\u4e0e\u5b50\u5e94\u7528\u63a5\u5165': 'sdk-packages-and-subapp-integration',
};

export function canonicalDocSlug(slug: string): string {
  return Object.hasOwn(englishDocSlugs, slug) ? englishDocSlugs[slug] : slug;
}
