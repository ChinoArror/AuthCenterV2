import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { ArrowLeft, BookOpen, CalendarDays, ChevronDown, Search, Shield } from 'lucide-react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ThemeToggle, useThemeMode } from './theme';
import { docsAlias, type DocsLanguage } from './seo';
import userGuideEnglish from '../docs/user-guide.en.md?raw';
import userGuideJapanese from '../docs/user-guide.ja.md?raw';
import './docs.css';
import { canonicalDocSlug } from './docsCatalog';

const sources = import.meta.glob('../developer-guides/{en,ja}/*.md', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>;

const preferredOrder = [
  'unified-login-and-silent-renewal',
  'subapp-integration',
  'oauth-and-external-registration',
  'test-identity-integration',
  'api-usage-limits',
  'integration-troubleshooting',
  'storage-and-transfer-sdks',
  'sdk-packages-and-subapp-integration',
];
const rank = (slug: string) => preferredOrder.includes(slug) ? preferredOrder.indexOf(slug) : preferredOrder.length;

export const seoDocuments = Object.entries(sources).map(([path, content]) => {
  const [, language, slug] = path.match(/\/(en|ja)\/([a-z0-9-]+)\.md$/)!;
  return {
    filename: slug + '.md',
    slug,
    title: content.match(/^#\s+(.+)$/m)?.[1]?.trim() || slug,
    updated: content.match(/^>\s*(?:Updated|更新日)[:：]\s*(\d{4}-\d{2}-\d{2})/m)?.[1] || '',
    content,
    language: language as DocsLanguage,
  };
}).sort((a, b) => rank(a.slug) - rank(b.slug) || a.slug.localeCompare(b.slug));

const guides: Record<DocsLanguage, string> = { en: userGuideEnglish, ja: userGuideJapanese };
const languageFromPath = (path: string): DocsLanguage => /^\/(?:dev|user)\/docs\/ja(?:\/|$)/.test(path) ? 'ja' : 'en';
const userGuideUpdated = (content: string) => content.match(/^>\s*(?:Updated|更新日)[:：]\s*(\d{4}-\d{2}-\d{2})/m)?.[1] || __DOCS_BUILD_DATE__;

export function DocsLanguageRedirect() {
  const navigate = useNavigate();
  const location = useLocation();
  useLayoutEffect(() => {
    const target = docsAlias(location.pathname, new URLSearchParams(location.search));
    if (target) navigate(target + location.hash, { replace: true });
  }, [location.hash, location.pathname, location.search, navigate]);
  return null;
}

function MarkdownArticle({ content, linkDocs, language }: { content: string; linkDocs?: boolean; language: DocsLanguage }) {
  return <div className="docs-markdown">
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
      h1: ({ children }) => <h2>{children}</h2>,
      a: ({ href = '', children }) => {
        if (linkDocs && !/^(?:[a-z]+:|\/|#)/i.test(href)) {
          const [relativePath, fragment] = href.split('#');
          const filename = decodeURIComponent(relativePath.split('/').pop() || '');
          const slug = canonicalDocSlug(filename.replace(/\.md$/i, ''));
          if (seoDocuments.some((doc) => doc.language === language && doc.slug === slug)) {
            return <Link to={`/dev/docs/${language}/${encodeURIComponent(slug)}${fragment ? `#${fragment}` : ''}`}>{children}</Link>;
          }
        }
        if (/^https?:\/\//i.test(href)) return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
        return <a href={href}>{children}</a>;
      },
    }}>{content}</ReactMarkdown>
  </div>;
}

function DocsShell({ title, subtitle, backTo, language, switchTo, children }: { title: string; subtitle: string; backTo: string; language: DocsLanguage; switchTo: (language: DocsLanguage) => string; children: React.ReactNode }) {
  const { theme, setTheme } = useThemeMode('light');
  useEffect(() => {
    const priorLanguage = document.documentElement.lang;
    const priorTitle = document.title;
    document.documentElement.lang = language;
    document.title = `${title} | Aryuki Auth Center`;
    return () => { document.documentElement.lang = priorLanguage; document.title = priorTitle; };
  }, [language, title]);
  return <div data-theme={theme} className="dashboard-theme docs-page min-h-dvh bg-[var(--bg)] text-[var(--text-primary)]">
    <header className="docs-header">
      <div className="docs-header-inner">
        <Link to={backTo} className="docs-brand" aria-label="Auth Center"><span className="ui-logo-badge"><Shield size={19} /></span><span>Auth Center</span></Link>
        <div className="docs-header-actions"><nav className="docs-language-switch" aria-label={language === 'ja' ? 'ドキュメントの言語' : 'Documentation language'}><Link to={switchTo('ja')} aria-current={language === 'ja' ? 'page' : undefined} lang="ja">日本語</Link><Link to={switchTo('en')} aria-current={language === 'en' ? 'page' : undefined} lang="en">English</Link></nav><ThemeToggle theme={theme} onChange={setTheme} /><Link to={backTo} className="ui-button-secondary docs-home"><ArrowLeft size={16} /> {language === 'ja' ? '戻る' : 'Back'}</Link></div>
      </div>
    </header>
    <main className="docs-container">
      <div className="docs-heading"><div><span className="docs-eyebrow"><BookOpen size={15} /> {language === 'ja' ? 'ドキュメント' : 'DOCUMENTATION'}</span><h1>{title}</h1><p>{subtitle}</p></div><span className="docs-published"><CalendarDays size={15} /> {language === 'ja' ? 'ページ更新日' : 'Page updated'} {__DOCS_BUILD_DATE__}</span></div>
      {children}
    </main>
  </div>;
}

export function SubappDocsPage() {
  const [params] = useSearchParams();
  const location = useLocation();
  const language = languageFromPath(location.pathname);
  const documents = useMemo(() => seoDocuments.filter((doc) => doc.language === language), [language]);
  const docSlug = location.pathname.replace(/^\/dev\/docs\/(?:en|ja)\/?/, '');
  const [search, setSearch] = useState('');
  const filename = params.get('doc');
  const selected = docSlug
    ? documents.find((doc) => doc.slug === docSlug)
    : documents.find((doc) => doc.filename === filename);
  const filtered = useMemo(() => documents.filter((doc) => `${doc.title} ${doc.filename} ${doc.content}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())), [documents, search]);
  useEffect(() => { window.scrollTo({ top: 0, behavior: 'instant' }); }, [selected?.filename]);

  return <DocsShell title={selected?.title || (language === 'ja' ? 'サブアプリ連携ガイド' : 'Subapp integration docs')} subtitle={language === 'ja' ? 'シングルサインオン、権限、テスト用ID、利用上限' : 'SSO, permissions, test identities, and quotas'} backTo="/dash" language={language} switchTo={(next) => `/dev/docs/${next}${selected ? `/${encodeURIComponent(selected.slug)}` : ''}${location.hash}`}>
    <div className="docs-layout">
      <aside className="docs-sidebar" aria-label={language === 'ja' ? 'ドキュメント一覧' : 'Document index'}>
        <div className="docs-search"><input aria-label={language === 'ja' ? 'ドキュメント内を検索' : 'Search documents'} placeholder={language === 'ja' ? 'ドキュメント内を検索' : 'Search documents'} value={search} onChange={(event) => setSearch(event.target.value)} /><Search size={18} /></div>
        <div className="docs-list" role="navigation" aria-label={language === 'ja' ? 'サブアプリ向けドキュメント' : 'Subapp documents'}>
          {filtered.map((doc) => <Link key={doc.filename} to={`/dev/docs/${language}/${encodeURIComponent(doc.slug)}`} className="docs-list-item" data-active={doc.filename === selected?.filename}><span>{doc.title}</span>{doc.updated && <small>{doc.updated}</small>}</Link>)}
          {!filtered.length && <p className="docs-empty">{language === 'ja' ? '該当するドキュメントがありません' : 'No matching documents'}</p>}
        </div>
      </aside>
      <article className="docs-article">
        {selected ? <><div className="docs-article-meta"><span>{language === 'ja' ? 'サブアプリ向けドキュメント' : 'Subapp guide'} / {documents.indexOf(selected) + 1} / {documents.length}</span>{selected.updated && <span>{language === 'ja' ? '更新日' : 'Updated'} {selected.updated}</span>}</div><MarkdownArticle content={selected.content} linkDocs language={language} /></> : <><div className="docs-article-meta"><span>{language === 'ja' ? 'すべてのドキュメント' : 'All documents'}</span><span>{documents.length} {language === 'ja' ? '件' : 'guides'}</span></div><nav className="docs-index-list" aria-label={language === 'ja' ? 'サブアプリ連携ガイド' : 'Subapp integration guides'}>{documents.map((doc) => <Link className="docs-index-row" key={doc.filename} to={`/dev/docs/${language}/${encodeURIComponent(doc.slug)}`}><span>{doc.title}</span>{doc.updated ? <small>{doc.updated}</small> : null}</Link>)}</nav></>}
      </article>
    </div>
  </DocsShell>;
}

export function UserDocsPage() {
  const location = useLocation();
  const language = languageFromPath(location.pathname);
  const guide = guides[language];
  const [open, setOpen] = useState(false);
  const sections = useMemo(() => [...guide.matchAll(/^##\s+(.+)$/gm)].map((match) => match[1]), [guide]);
  return <DocsShell title={language === 'ja' ? 'ユーザーガイド' : 'User guide'} subtitle={language === 'ja' ? 'ログイン、プロフィール、アカウントのセキュリティ' : 'Sign-in, profile, and account security'} backTo="/user" language={language} switchTo={(next) => `/user/docs/${next}${location.hash}`}>
    <div className="docs-layout docs-user-layout">
      <aside className="docs-sidebar docs-user-nav" aria-label={language === 'ja' ? '目次' : 'Guide contents'}>
        <button type="button" className="docs-mobile-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>{language === 'ja' ? '目次' : 'Contents'} <ChevronDown size={16} /></button>
        <nav className={open ? 'docs-list is-open' : 'docs-list'}>{sections.map((section, index) => <a key={section} href={`#guide-${index}`} className="docs-list-item" onClick={() => setOpen(false)}>{section}</a>)}</nav>
      </aside>
      <article className="docs-article"><div className="docs-article-meta"><span>{language === 'ja' ? 'ユーザーガイド' : 'User guide'}</span><span>{language === 'ja' ? '更新日' : 'Updated'} {userGuideUpdated(guide)}</span></div><UserGuideArticle content={guide.replace(/^# [^\n]+\n+/, '')} /></article>
    </div>
  </DocsShell>;
}

function UserGuideArticle({ content }: { content: string }) {
  let section = 0;
  return <div className="docs-markdown"><ReactMarkdown remarkPlugins={[remarkGfm]} components={{
    h2: ({ children }) => <h2 id={`guide-${section++}`}>{children}</h2>,
    a: ({ href = '/user', children }) => href.startsWith('/') && !href.startsWith('//') ? <Link to={href}>{children}</Link> : <a href={href}>{children}</a>,
  }}>{content}</ReactMarkdown></div>;
}
