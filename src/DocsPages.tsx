import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useThemeMode } from './theme';
import { docsAlias, type DocsLanguage } from './seo';
import userGuideEnglish from '../docs/user-guide.en.md?raw';
import userGuideJapanese from '../docs/user-guide.ja.md?raw';
import adminGuideEnglish from '../docs/admin-guide.en.md?raw';
import adminGuideJapanese from '../docs/admin-guide.ja.md?raw';
import './docs.css';
import { canonicalDocSlug } from './docsCatalog';
import { highlight, languageLabel } from './docsHighlight';

// Aryuki Account documentation. Same shell, CSS (docs.css, generated from Billing) and highlighter as Billing's docs:
// section navigation, breadcrumbs, page contents with stable EN/JA anchors, real section-level search, callouts,
// highlighted copyable code and previous/next. Renders on the server for the public SEO pages, so nothing here
// touches window during render.

const sources = import.meta.glob('../developer-guides/{en,ja}/*.md', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>;

// Reading order and grouping for the developer guides.
const groups: Array<{ label: [string, string]; slugs: string[] }> = [
  { label: ['Get started', 'はじめに'], slugs: ['subapp-integration-v2', 'sdk-packages-and-subapp-integration', 'unified-login-and-silent-renewal'] },
  { label: ['Features', '機能'], slugs: ['mcp-integration-v2', 'privacy-policy-requirements', 'oauth-and-external-registration', 'api-usage-limits', 'storage-and-transfer-sdks', 'test-identity-integration'] },
  { label: ['Help', 'ヘルプ'], slugs: ['integration-troubleshooting'] },
  { label: ['Legacy Apps', 'Legacy App'], slugs: ['subapp-integration'] },
];
const preferredOrder = groups.flatMap(g => g.slugs);
const rank = (slug: string) => preferredOrder.includes(slug) ? preferredOrder.indexOf(slug) : preferredOrder.length;

const strings = {
  en: { docs: 'Docs', dev: 'Developer docs', user: 'User guide', search: 'Search docs', none: 'No matching sections. Try a different word.', onThisPage: 'On this page', previous: 'Previous', next: 'Next', updated: 'Updated', menu: 'Open navigation', theme: 'Switch between light and dark theme', language: 'Documentation language', sections: 'Documentation sections', nav: 'Documentation navigation', copy: 'Copy', copied: 'Copied', copyFailed: 'Copy failed', breadcrumb: 'Breadcrumb', anchor: 'Link to this section', account: 'Your account', billing: 'Billing docs', skip: 'Skip to content', devIntro: 'Sign people in with Aryuki Account, keep sessions alive, and connect your App to Billing.', userIntro: 'Sign in, keep your account secure and manage how Apps use it.', notFound: 'This guide does not exist. Choose one from the list.', help: 'Something missing or wrong? Tell us from Notifications in your account.' },
  ja: { docs: 'ドキュメント', dev: '開発者向け', user: 'ユーザーガイド', search: 'ドキュメントを検索', none: '一致する内容がありません。別の言葉で試してください。', onThisPage: 'このページの内容', previous: '前へ', next: '次へ', updated: '更新日', menu: 'ナビゲーションを開く', theme: 'ライト／ダークテーマを切り替え', language: 'ドキュメントの言語', sections: 'ドキュメントの種類', nav: 'ドキュメントのナビゲーション', copy: 'コピー', copied: 'コピーしました', copyFailed: 'コピーできません', breadcrumb: 'パンくずリスト', anchor: 'このセクションへのリンク', account: 'アカウント', billing: 'Billing ドキュメント', skip: '本文へ移動', devIntro: 'Aryuki Account でサインインさせ、セッションを維持し、App を Billing に接続します。', userIntro: 'サインイン、アカウントの保護、App による利用の管理について説明します。', notFound: 'このガイドは存在しません。一覧から選んでください。', help: '不足や誤りがあれば、アカウントの通知からお知らせください。' },
} as const;

type Heading = { level: number; id: string; text: string };
const plainText = (md: string) => md.replace(/`([^`]*)`/g, '$1').replace(/\*\*|__|\*|_/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').trim();
const slugify = (text: string, used: Set<string>) => {
  let base = plainText(text).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9\s-]/g, '').trim().replace(/[\s-]+/g, '-').slice(0, 60) || 'section';
  let slug = base; let n = 2;
  while (used.has(slug)) slug = `${base}-${n++}`;
  used.add(slug);
  return slug;
};
// Headings outside code fences, with "{#id}" overrides.
function readHeadings(md: string): Array<{ level: number; text: string; explicit?: string }> {
  const out: Array<{ level: number; text: string; explicit?: string }> = [];
  let fence = false;
  for (const line of md.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
    const m = !fence && line.match(/^(#{2,4})\s+(.+?)\s*$/);
    if (!m) continue;
    const explicit = m[2].match(/\s*\{#([a-z0-9-]+)\}$/);
    out.push({ level: m[1].length, text: explicit ? m[2].slice(0, explicit.index) : m[2], explicit: explicit?.[1] });
  }
  return out;
}
// Japanese pages reuse the English anchor at the same position when both have the same outline, so switching
// language keeps the reader on the same section.
function headingIds(md: string, english?: string): Heading[] {
  const own = readHeadings(md);
  const en = english ? readHeadings(english) : null;
  const usedEn = new Set<string>();
  const enIds = en && en.length === own.length && en.every((h, i) => h.level === own[i].level) ? en.map(h => h.explicit ?? slugify(h.text, usedEn)) : null;
  const used = new Set<string>();
  return own.map((h, i) => { const id = h.explicit ?? enIds?.[i] ?? slugify(h.text, used); used.add(id); return { level: h.level, id, text: plainText(h.text) }; });
}

type Doc = { filename: string; slug: string; title: string; updated: string; lead: string; summary: string; content: string; body: string; language: DocsLanguage; headings: Heading[] };
const raw = Object.entries(sources).map(([path, content]) => {
  const [, language, slug] = path.match(/\/(en|ja)\/([a-z0-9-]+)\.md$/)!;
  return { path, language: language as DocsLanguage, slug, content: content.replace(/\r\n/g, '\n') };
});
// Leading "# Title" and "> Updated: date. …" become page title, date and an introductory note.
function splitDoc(content: string) {
  let body = content;
  const title = body.match(/^#\s+(.+)$/m)?.[1]?.trim() || '';
  body = body.replace(/^#\s+.+\n+/, '');
  const meta = body.match(/^>\s*(?:Updated|更新日)[:：]\s*(\d{4}-\d{2}-\d{2})[.。]?\s*(.*)\n+/);
  let lead = '';
  if (meta) { body = body.slice(meta[0].length); lead = meta[2].trim(); }
  const summary = plainText(body.split('\n\n').find(p => p.trim() && !/^[#>|`~-]/.test(p.trim())) || '').replace(/\s+/g, ' ').slice(0, 180);
  return { title, updated: meta?.[1] || '', lead, body, summary };
}
export const seoDocuments: Doc[] = raw.map(d => {
  const parts = splitDoc(d.content);
  const english = d.language === 'ja' ? raw.find(o => o.language === 'en' && o.slug === d.slug) : undefined;
  return { filename: d.slug + '.md', slug: d.slug, title: parts.title || d.slug, updated: parts.updated, lead: parts.lead, summary: parts.summary, content: d.content, body: parts.body,
    language: d.language, headings: headingIds(parts.body, english ? splitDoc(english.content).body : undefined) };
}).sort((a, b) => rank(a.slug) - rank(b.slug) || a.slug.localeCompare(b.slug));

const guides: Record<DocsLanguage, string> = { en: userGuideEnglish.replace(/\r\n/g, '\n'), ja: userGuideJapanese.replace(/\r\n/g, '\n') };
const guideParts = { en: splitDoc(guides.en), ja: splitDoc(guides.ja) };
const guideHeadings = { en: headingIds(guideParts.en.body), ja: headingIds(guideParts.ja.body, guideParts.en.body) };
const adminParts = { en: splitDoc(adminGuideEnglish.replace(/\r\n/g, '\n')), ja: splitDoc(adminGuideJapanese.replace(/\r\n/g, '\n')) };
const adminHeadings = { en: headingIds(adminParts.en.body), ja: headingIds(adminParts.ja.body, adminParts.en.body) };
const languageFromPath = (path: string): DocsLanguage => /^\/(?:dev|user)\/docs\/ja(?:\/|$)/.test(path) ? 'ja' : 'en';

// Section-level search index for one language: every h2/h3 of every guide and the user guide.
type Entry = { title: string; section: string; area: string; href: string; text: string };
function sectionsOf(body: string, headings: Heading[]) {
  const chunks: string[] = []; let current: string[] = []; let fence = false;
  for (const line of body.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (!fence && /^#{2,4}\s/.test(line)) { chunks.push(current.join('\n')); current = []; continue; }
    current.push(line);
  }
  chunks.push(current.join('\n'));
  const strip = (s: string) => plainText(s.replace(/^\s*(```|~~~)[\s\S]*?^\s*(```|~~~)/gm, ' ').replace(/^[>|#-]+/gm, ' ')).replace(/\s+/g, ' ');
  return { intro: strip(chunks[0]), parts: headings.map((h, i) => ({ heading: h, text: strip(chunks[i + 1] || '') })) };
}
const searchIndex: Record<DocsLanguage, Entry[]> = { en: [], ja: [] };
for (const language of ['en', 'ja'] as const) {
  const t = strings[language];
  for (const doc of seoDocuments.filter(d => d.language === language)) {
    const href = `/dev/docs/${language}/${doc.slug}`;
    const { intro, parts } = sectionsOf(doc.body, doc.headings);
    searchIndex[language].push({ title: doc.title, section: '', area: t.dev, href, text: doc.lead + ' ' + intro });
    for (const p of parts.filter(p => p.heading.level <= 3)) searchIndex[language].push({ title: doc.title, section: p.heading.text, area: t.dev, href: `${href}#${p.heading.id}`, text: p.text });
  }
  const { intro, parts } = sectionsOf(guideParts[language].body, guideHeadings[language]);
  searchIndex[language].push({ title: t.user, section: '', area: t.user, href: `/user/docs/${language}`, text: intro });
  for (const p of parts.filter(p => p.heading.level <= 3)) searchIndex[language].push({ title: t.user, section: p.heading.text, area: t.user, href: `/user/docs/${language}#${p.heading.id}`, text: p.text });
  const admin = sectionsOf(adminParts[language].body, adminHeadings[language]);
  for (const p of admin.parts.filter(p => p.heading.level <= 3)) searchIndex[language].push({ title: adminParts[language].title, section: p.heading.text, area: t.user, href: `/user/docs/${language}/admin#${p.heading.id}`, text: p.text });
}

export function DocsLanguageRedirect() {
  const navigate = useNavigate();
  const location = useLocation();
  useLayoutEffect(() => {
    const target = docsAlias(location.pathname, new URLSearchParams(location.search));
    if (target) navigate(target + location.hash, { replace: true });
  }, [location.hash, location.pathname, location.search, navigate]);
  return null;
}

// remark plugin: heading ids from the precomputed list, and GitHub-style callouts (> [!NOTE] …).
type MdNode = { type: string; depth?: number; value?: string; children?: MdNode[]; data?: Record<string, any> };
const calloutNames: Record<string, [string, string]> = { note: ['Note', '注記'], tip: ['Tip', 'ヒント'], important: ['Important', '重要'], warning: ['Warning', '注意'] };
function remarkDocs(options: { headings: Heading[]; language: DocsLanguage }) {
  return (tree: MdNode) => {
    let index = 0;
    const walk = (node: MdNode) => {
      if (node.type === 'heading' && node.depth && node.depth >= 2 && node.depth <= 4) {
        const heading = options.headings[index++];
        const last = node.children?.[node.children.length - 1];
        if (last?.type === 'text' && last.value) last.value = last.value.replace(/\s*\{#[a-z0-9-]+\}\s*$/, '');
        if (heading) node.data = { ...node.data, hProperties: { ...(node.data?.hProperties || {}), id: heading.id } };
      }
      if (node.type === 'blockquote') {
        const first = node.children?.[0]?.children?.[0];
        const match = first?.type === 'text' && first.value?.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING)\]\s*/);
        if (match && first) {
          const kind = match[1].toLowerCase();
          first.value = first.value!.slice(match[0].length);
          node.data = { hProperties: { className: ['docs-callout'], 'data-kind': kind } };
          node.children!.unshift({ type: 'paragraph', data: { hName: 'span', hProperties: { className: ['docs-callout-title'] } }, children: [{ type: 'text', value: calloutNames[kind][options.language === 'ja' ? 1 : 0] }] });
        }
      }
      node.children?.forEach(walk);
    };
    walk(tree);
  };
}

function CodeBlock({ code, language, t }: { code: string; language: string; t: typeof strings[DocsLanguage] }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  const copy = async () => {
    try { await navigator.clipboard.writeText(code); setState('done'); } catch { setState('failed'); }
    window.setTimeout(() => setState('idle'), 1800);
  };
  return <div className="docs-code"><div className="docs-code-head"><span>{languageLabel(language)}</span>
    <button type="button" className="docs-copy" data-state={state === 'done' ? 'done' : undefined} onClick={() => void copy()}>
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" /></svg>
      <span>{state === 'done' ? t.copied : state === 'failed' ? t.copyFailed : t.copy}</span></button></div>
    <pre tabIndex={0}><code className={`language-${language}`} dangerouslySetInnerHTML={{ __html: highlight(code, language) }} /></pre></div>;
}

function MarkdownArticle({ content, headings, language, linkDocs }: { content: string; headings: Heading[]; language: DocsLanguage; linkDocs?: boolean }) {
  const t = strings[language];
  const anchor = (Tag: 'h2' | 'h3' | 'h4') => ({ children, id }: any) => <Tag id={id}>{children}{id && <a className="docs-anchor" href={`#${id}`} aria-label={t.anchor}>#</a>}</Tag>;
  return <article className="docs-prose">
    <ReactMarkdown remarkPlugins={[remarkGfm, [remarkDocs, { headings, language }]]} components={{
      h1: anchor('h2'), h2: anchor('h2'), h3: anchor('h3'), h4: anchor('h4'),
      table: ({ children }) => <div className="docs-table"><table>{children}</table></div>,
      pre: ({ children }) => <>{children}</>,
      code: ({ className, children }) => {
        const text = String(children ?? '');
        const lang = /language-([\w-]+)/.exec(className || '')?.[1];
        return lang || text.includes('\n') ? <CodeBlock code={text.replace(/\n$/, '')} language={lang || 'text'} t={t} /> : <code>{children}</code>;
      },
      a: ({ href = '', children }) => {
        if (linkDocs && !/^(?:[a-z]+:|\/|#)/i.test(href)) {
          const [relativePath, fragment] = href.split('#');
          const slug = canonicalDocSlug(decodeURIComponent(relativePath.split('/').pop() || '').replace(/\.md$/i, ''));
          if (seoDocuments.some(doc => doc.language === language && doc.slug === slug)) return <Link to={`/dev/docs/${language}/${encodeURIComponent(slug)}${fragment ? `#${fragment}` : ''}`}>{children}</Link>;
        }
        if (/^https?:\/\//i.test(href)) return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
        if (href.startsWith('/') && !href.startsWith('//')) return <Link to={href}>{children}</Link>;
        return <a href={href}>{children}</a>;
      },
    }}>{content}</ReactMarkdown>
  </article>;
}

const Icon = { menu: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" /></svg>,
  search: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>,
  theme: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>,
  logo: <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" /></svg> };

function DocsSearch({ language, t }: { language: DocsLanguage; t: typeof strings[DocsLanguage] }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const results = useMemo(() => {
    if (!terms.length) return [];
    return searchIndex[language].map(e => {
      const head = (e.title + ' ' + e.section).toLowerCase(); const body = e.text.toLowerCase();
      if (!terms.every(term => head.includes(term) || body.includes(term))) return null;
      return [terms.reduce((s, term) => s + (e.section.toLowerCase().includes(term) ? 6 : 0) + (e.title.toLowerCase().includes(term) ? 3 : 0) + (body.includes(term) ? 1 : 0), 0), e] as const;
    }).filter(Boolean).sort((a, b) => b![0] - a![0]).slice(0, 12).map(r => r![1]);
  }, [language, query]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      if (event.key === '/' && !event.isComposing && !/^(INPUT|TEXTAREA|SELECT)$/.test(el?.tagName ?? '') && !el?.isContentEditable) { event.preventDefault(); input.current?.focus(); }
    };
    const onPointer = (event: PointerEvent) => { if (!(event.target as HTMLElement).closest('.docs-search')) setOpen(false); };
    document.addEventListener('keydown', onKey); document.addEventListener('pointerdown', onPointer);
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('pointerdown', onPointer); };
  }, []);
  const go = (href: string) => { setOpen(false); setQuery(''); input.current?.blur(); navigate(href); };
  const mark = (value: string) => {
    if (!terms.length) return value;
    const re = new RegExp('(' + terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi');
    return value.split(re).map((part, i) => i % 2 ? <mark key={i}>{part}</mark> : part);
  };
  const snippet = (text: string) => {
    const lower = text.toLowerCase(); const hits = terms.map(term => lower.indexOf(term)).filter(i => i >= 0);
    const at = Math.max(0, (hits.length ? Math.min(...hits) : 0) - 50);
    return (at > 0 ? '…' : '') + text.slice(at, at + 170) + (text.length > at + 170 ? '…' : '');
  };
  const expanded = open && terms.length > 0;
  return <div className="docs-search" role="search">{Icon.search}
    <input ref={input} type="search" placeholder={t.search} aria-label={t.search} autoComplete="off" role="combobox" aria-expanded={expanded} aria-controls="docs-results" aria-autocomplete="list"
      aria-activedescendant={expanded && results[active] ? `docs-r-${active}` : undefined} value={query}
      onChange={event => { setQuery(event.target.value); setOpen(true); setActive(0); }} onFocus={() => setOpen(true)}
      onKeyDown={event => {
        if (event.key === 'ArrowDown' && results.length) { event.preventDefault(); setActive((active + 1) % results.length); }
        else if (event.key === 'ArrowUp' && results.length) { event.preventDefault(); setActive((active - 1 + results.length) % results.length); }
        else if (event.key === 'Enter' && expanded && results[active]) { event.preventDefault(); go(results[active].href); }
        else if (event.key === 'Escape') { if (expanded) { event.preventDefault(); setOpen(false); } else input.current?.blur(); }
      }} />
    <kbd aria-hidden="true">/</kbd>
    <ul id="docs-results" className="docs-results" role="listbox" aria-label={t.search} hidden={!expanded}>
      {results.map((e, i) => <li key={e.href} role="presentation"><a id={`docs-r-${i}`} role="option" aria-selected={i === active} href={e.href} onClick={event => { event.preventDefault(); go(e.href); }} onMouseEnter={() => setActive(i)}>
        <span className="r-path">{e.area} › {e.title}</span><span className="r-title">{mark(e.section || e.title)}</span><span className="r-snippet">{mark(snippet(e.text))}</span></a></li>)}
      {expanded && !results.length && <li className="r-empty">{t.none}</li>}
    </ul>
  </div>;
}

type NavGroup = { label: string; items: Array<{ href: string; title: string; current: boolean; sub?: Heading[] }> };
function DocsShell({ language, area, title, summary, updated, crumbs, nav, headings, switchTo, prev, next, children, cards }: {
  language: DocsLanguage; area: 'dev' | 'user'; title: string; summary?: string; updated?: string; crumbs: Array<{ label: string; href?: string }>;
  nav: NavGroup[]; headings: Heading[]; switchTo: (l: DocsLanguage) => string; prev?: { href: string; title: string }; next?: { href: string; title: string };
  children: React.ReactNode; cards?: React.ReactNode;
}) {
  const t = strings[language];
  const location = useLocation();
  const { theme, setTheme } = useThemeMode('light');
  const [menuOpen, setMenuOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const menuButton = useRef<HTMLButtonElement>(null);
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const priorLanguage = document.documentElement.lang; const priorTitle = document.title;
    document.documentElement.lang = language;
    document.title = `${title} | Aryuki Account`;
    return () => { document.documentElement.lang = priorLanguage; document.title = priorTitle; };
  }, [language, title]);
  // Deep links: scroll to the section in the hash after navigation, otherwise to the top of the new page.
  useEffect(() => {
    const id = decodeURIComponent(location.hash.slice(1));
    const target = id ? document.getElementById(id) : null;
    if (target) target.scrollIntoView({ block: 'start' }); else window.scrollTo({ top: 0 });
  }, [location.pathname, location.hash]);
  useEffect(() => { setMenuOpen(false); }, [location.pathname, location.hash]);
  useEffect(() => {
    if (!menuOpen) return;
    navRef.current?.querySelector<HTMLElement>('a[aria-current="page"], a')?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { setMenuOpen(false); menuButton.current?.focus(); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menuOpen]);
  // Page contents: mark the section being read.
  useEffect(() => {
    if (!headings.length || typeof IntersectionObserver === 'undefined') return;
    const targets = headings.filter(h => h.level <= 3).map(h => document.getElementById(h.id)).filter(Boolean) as HTMLElement[];
    const visible = new Set<Element>();
    const observer = new IntersectionObserver(entries => {
      for (const e of entries) e.isIntersecting ? visible.add(e.target) : visible.delete(e.target);
      const hit = targets.find(el => visible.has(el)) ?? targets.filter(el => el.getBoundingClientRect().top < 120).pop();
      setCurrent(hit?.id ?? '');
    }, { rootMargin: '-64px 0px -65% 0px' });
    targets.forEach(el => observer.observe(el));
    return () => observer.disconnect();
  }, [headings, location.pathname]);
  const toc = headings.filter(h => h.level <= 3);
  const sectionLinks = [{ href: `/dev/docs/${language}`, label: t.dev, active: area === 'dev' }, { href: `/user/docs/${language}`, label: t.user, active: area === 'user' }];
  const languages = (['en', 'ja'] as const).map(code => <Link key={code} to={switchTo(code)} lang={code} hrefLang={code} aria-current={code === language ? 'page' : undefined}>{code === 'en' ? 'English' : '日本語'}</Link>);
  const tocList = <ul>{toc.map(h => <li key={h.id}><a className={`lvl-${h.level}`} href={`#${h.id}`} aria-current={current === h.id ? 'true' : undefined}>{h.text}</a></li>)}</ul>;
  return <div data-theme={theme} className="docs">
    <a className="docs-skip" href="#content">{t.skip}</a>
    <header className="docs-top">
      <button ref={menuButton} type="button" className="docs-icon-btn docs-menu-btn" aria-controls="docs-nav" aria-expanded={menuOpen} aria-label={t.menu} onClick={() => setMenuOpen(!menuOpen)}>{Icon.menu}</button>
      <Link className="docs-brand" to={`/${area}/docs/${language}`}><span className="docs-brand-mark">{Icon.logo}</span>Aryuki Account <small>{t.docs}</small></Link>
      <nav className="docs-sections" aria-label={t.sections}>{sectionLinks.map(s => <Link key={s.href} to={s.href} aria-current={s.active ? 'true' : undefined}>{s.label}</Link>)}
        <a href={`${billingDocsOrigin()}/dev/docs/${language}`}>{t.billing}</a></nav>
      <div className="docs-top-end">
        <DocsSearch language={language} t={t} />
        <nav className="docs-lang" aria-label={t.language}>{languages}</nav>
        <button type="button" className="docs-icon-btn" aria-label={t.theme} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>{Icon.theme}</button>
      </div>
    </header>
    <div className="docs-scrim" data-open={menuOpen} onClick={() => setMenuOpen(false)} />
    <div className="docs-body">
      <nav ref={navRef} className="docs-nav" id="docs-nav" aria-label={t.nav} data-open={menuOpen}>
        <div className="docs-nav-sections"><h2>{t.sections}</h2><ul>{sectionLinks.map(s => <li key={s.href}><Link to={s.href} aria-current={s.active ? 'page' : undefined}>{s.label}</Link></li>)}</ul>
          <h2>{t.language}</h2><ul>{languages.map(l => <li key={l.key}>{l}</li>)}</ul></div>
        {nav.map(g => <React.Fragment key={g.label}><h2>{g.label}</h2><ul>{g.items.map(item => <li key={item.href}>
          <Link to={item.href} aria-current={item.current ? 'page' : undefined}>{item.title}</Link>
          {item.current && item.sub && item.sub.length > 1 && <ul className="docs-nav-sub">{item.sub.map(h => <li key={h.id}><a href={`#${h.id}`}>{h.text}</a></li>)}</ul>}</li>)}</ul></React.Fragment>)}
        <h2>{t.account}</h2><ul><li><a href="/user">{language === 'ja' ? 'アカウントを開く' : 'Open your account'}</a></li></ul>
      </nav>
      <main className="docs-main" id="content" tabIndex={-1}>
        <nav className="docs-crumbs" aria-label={t.breadcrumb}><ol>{crumbs.map((c, i) => <li key={i}>{c.href ? <Link to={c.href}>{c.label}</Link> : c.label}</li>)}</ol></nav>
        <header><h1>{title}</h1>{summary && <p>{summary}</p>}{updated && <div className="docs-meta"><span>{t.updated} {updated}</span></div>}
          {toc.length > 0 && <details className="docs-toc-inline"><summary>{t.onThisPage}</summary>{tocList}</details>}</header>
        {cards}
        {children}
        {(prev || next) && <nav className="docs-pager" aria-label={`${t.previous} / ${t.next}`}>
          {prev && <Link className="prev" to={prev.href} rel="prev"><small>{t.previous}</small>{prev.title}</Link>}
          {next && <Link className="next" to={next.href} rel="next"><small>{t.next}</small>{next.title}</Link>}</nav>}
        <p className="docs-help">{t.help}</p>
      </main>
      {toc.length ? <aside className="docs-toc" aria-labelledby="toc-title"><h2 id="toc-title">{t.onThisPage}</h2>{tocList}</aside> : <span />}
    </div>
  </div>;
}

// Billing's public docs live on the Billing origin for this deployment (international or China).
function billingDocsOrigin() {
  if (typeof window === 'undefined') return 'https://billing.aryuki.com';
  const { protocol, hostname, port } = window.location;
  if (hostname.endsWith('.localhost')) return `${protocol}//${hostname.replace(/^accounts\./, 'billing.')}${port ? ':' + (Number(port) + 1) : ''}`;
  return hostname.endsWith('.aryuki.cn') ? 'https://billing.aryuki.cn' : 'https://billing.aryuki.com';
}

export function SubappDocsPage() {
  const location = useLocation();
  const language = languageFromPath(location.pathname);
  const t = strings[language];
  const li = language === 'ja' ? 1 : 0;
  const documents = useMemo(() => seoDocuments.filter(doc => doc.language === language), [language]);
  const docSlug = decodeURIComponent(location.pathname.replace(/^\/dev\/docs\/(?:en|ja)\/?/, ''));
  const selected = docSlug ? documents.find(doc => doc.slug === docSlug) : undefined;
  const ordered = groups.flatMap(g => g.slugs).map(slug => documents.find(d => d.slug === slug)).filter(Boolean) as Doc[];
  for (const doc of documents) if (!ordered.includes(doc)) ordered.push(doc);
  const nav: NavGroup[] = groups.map(g => ({ label: g.label[li], items: g.slugs.map(slug => documents.find(d => d.slug === slug)).filter(Boolean).map(d => ({ href: `/dev/docs/${language}/${d!.slug}`, title: d!.title, current: d === selected, sub: d!.headings.filter(h => h.level === 2) })) }));
  const at = selected ? ordered.indexOf(selected) : -1;
  const link = (d?: Doc) => d && { href: `/dev/docs/${language}/${d.slug}`, title: d.title };
  const group = selected && groups.find(g => g.slugs.includes(selected.slug));
  if (docSlug && !selected) {
    return <DocsShell language={language} area="dev" title={t.dev} summary={t.notFound} crumbs={[{ label: t.docs, href: `/dev/docs/${language}` }, { label: t.dev }]} nav={nav} headings={[]} switchTo={next => `/dev/docs/${next}`}>{null}</DocsShell>;
  }
  return <DocsShell language={language} area="dev" title={selected?.title ?? t.dev} summary={selected ? undefined : t.devIntro} updated={selected?.updated}
    crumbs={[{ label: t.docs, href: `/dev/docs/${language}` }, { label: t.dev, href: selected ? `/dev/docs/${language}` : undefined }, ...(group ? [{ label: group.label[li] }] : [])]}
    nav={nav} headings={selected?.headings ?? []} switchTo={next => `/dev/docs/${next}${selected ? `/${encodeURIComponent(selected.slug)}` : ''}${location.hash}`}
    prev={link(ordered[at - 1])} next={selected ? link(ordered[at + 1]) : link(ordered[0])}
    cards={!selected && <div className="docs-cards">{ordered.map(d => <Link key={d.slug} to={`/dev/docs/${language}/${d.slug}`}><strong>{d.title}</strong><span>{d.summary}</span></Link>)}</div>}>
    {selected && <>
      {selected.lead && <div className="docs-prose"><blockquote className="docs-callout" data-kind="note"><span className="docs-callout-title">{language === 'ja' ? '注記' : 'Note'}</span><MarkdownInline text={selected.lead} language={language} /></blockquote></div>}
      <MarkdownArticle content={selected.body} headings={selected.headings} language={language} linkDocs />
    </>}
  </DocsShell>;
}

function MarkdownInline({ text, language }: { text: string; language: DocsLanguage }) {
  return <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
    a: ({ href = '', children }) => {
      const slug = canonicalDocSlug(decodeURIComponent(href.split('#')[0].split('/').pop() || '').replace(/\.md$/i, ''));
      return !/^(?:[a-z]+:|\/|#)/i.test(href) && seoDocuments.some(d => d.language === language && d.slug === slug) ? <Link to={`/dev/docs/${language}/${slug}`}>{children}</Link> : <a href={href}>{children}</a>;
    },
  }}>{text}</ReactMarkdown>;
}

export function UserDocsPage() {
  const location = useLocation();
  const language = languageFromPath(location.pathname);
  const t = strings[language];
  const parts = guideParts[language];
  const headings = guideHeadings[language];
  const nav = userNav(language, 'user');
  return <DocsShell language={language} area="user" title={parts.title || t.user} summary={t.userIntro} updated={parts.updated || __DOCS_BUILD_DATE__}
    crumbs={[{ label: t.docs, href: `/dev/docs/${language}` }, { label: t.user }]} nav={nav} headings={headings} switchTo={next => `/user/docs/${next}${location.hash}`}
    next={{ href: `/user/docs/${language}/admin`, title: adminParts[language].title }}>
    {parts.lead && <div className="docs-prose"><MarkdownInline text={parts.lead} language={language} /></div>}
    <MarkdownArticle content={parts.body} headings={headings} language={language} />
  </DocsShell>;
}

function userNav(language: DocsLanguage, current: 'user' | 'admin'): NavGroup[] {
  const t = strings[language];
  return [{ label: t.user, items: [
      { href: `/user/docs/${language}`, title: guideParts[language].title || t.user, current: current === 'user', sub: guideHeadings[language].filter(h => h.level === 2) },
      { href: `/user/docs/${language}/admin`, title: adminParts[language].title, current: current === 'admin', sub: adminHeadings[language].filter(h => h.level === 2) }] },
    { label: language === 'ja' ? '関連' : 'Related', items: [{ href: `/dev/docs/${language}`, title: t.dev, current: false }] }];
}

export function AdminDocsPage() {
  const location = useLocation();
  const language = languageFromPath(location.pathname);
  const t = strings[language];
  const parts = adminParts[language];
  return <DocsShell language={language} area="user" title={parts.title} summary={language === 'ja' ? 'ユーザー、登録コード、App、セキュリティの管理。' : 'Manage people, registration codes, Apps and security.'} updated={parts.updated}
    crumbs={[{ label: t.docs, href: `/dev/docs/${language}` }, { label: t.user, href: `/user/docs/${language}` }, { label: parts.title }]}
    nav={userNav(language, 'admin')} headings={adminHeadings[language]} switchTo={next => `/user/docs/${next}/admin${location.hash}`}
    prev={{ href: `/user/docs/${language}`, title: guideParts[language].title }}>
    {parts.lead && <div className="docs-prose"><MarkdownInline text={parts.lead} language={language} /></div>}
    <MarkdownArticle content={parts.body} headings={adminHeadings[language]} language={language} />
  </DocsShell>;
}
