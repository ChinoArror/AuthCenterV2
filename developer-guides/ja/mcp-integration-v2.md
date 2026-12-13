# SubApp の MCP 連携（V2）

> 更新日: 2026-12-13。V2 SubApp が MCP サーバーを公開し、AI アプリ（ChatGPT、Claude、Claude Code、Codex、VS Code など）が本人の許可のもとで利用できるようにする方法です。Aryuki Account が OAuth 認可サーバーで、App の MCP エンドポイントは保護リソースです。

## 仕組み {#overview}

1. AI アプリがトークンなしで MCP エンドポイントを呼ぶと、保護リソースメタデータを示す `WWW-Authenticate` ヘッダー付きの **401** を受け取ります。
2. AI アプリは Aryuki Account を見つけて登録（Client ID Metadata Document または自動登録）し、本人を Aryuki Account に案内します。
3. 本人はサインインし、App（アイコン、説明、ホームページ、プライバシーポリシー、利用規約）、AI アプリ、要求された権限を確認して、期間を選んで承認します。
4. AI アプリは、対象がこの MCP エンドポイントである 10 分間のアクセストークンを受け取り、ローテーションするリフレッシュトークンで更新します。
5. サーバーはすべてのリクエストをローカルで検証し、ツールの権限を確認して実行します。

AI アプリごとに App への認可が分かれ、本人はアカウントの「接続中のエージェント」で管理します。

## 前提条件 {#requirements}

- **プライバシーポリシー**（[要件](privacy-policy-requirements.md)）を含む App プロフィールのある **V2 App**。アイコン、ホームページ、利用規約もできるだけ設定します。
- ポート 443 の公開 HTTPS の MCP エンドポイント（例: `https://app.example/mcp`）。Streamable HTTP を使います。
- App の既存のサービス認証情報（バックエンドに保管）。
- 未公開のヘルパーパッケージ `@aryuki-dev/mcp-auth`（プラットフォームチームに依頼）、または以下の規則を満たす同等の実装。

## 担当と作業の順序 {#roles}

| 順序 | 担当 | 作業 | 場所 |
| --- | --- | --- | --- |
| 1 | 管理者 | V2 App を登録し（未登録の場合）、App プロフィール（アイコン、プライバシーポリシー、ホームページ、利用規約）を設定する | コンソール › アプリケーション › 対象の App |
| 2 | 開発者 | MCP エンドポイント、保護リソースメタデータ、マニフェストを実装する（手順 1、3〜7） | SubApp |
| 3 | 管理者 | App の MCP リソースを追加する | コンソール › AI エージェント（MCP） › リソースを追加 |
| 4 | 開発者 | デプロイし、App がマニフェストを送信する | `POST /v2/auth/mcp-manifest` |
| 5 | 管理者 | リビジョン（スコープ、リスク、ツール）を確認して承認し、リソースを有効化する | コンソール › AI エージェント（MCP） › リビジョン |
| 6 | 開発者 | 実際の AI クライアントで確認する（[連携を確認する](#testing)） | Codex、ChatGPT、Claude Code、VS Code |

マニフェストを変更するたびに 4〜5 を繰り返します。変更のない再送信は無視されるため、デプロイのたびや定期的に送信しても問題ありません。

## SDK を使ったクイックスタート {#quickstart}

`@aryuki-dev/mcp-auth` が手順 3〜7 を実装します。Cloudflare Worker では概ね次のようになります（参照実装を簡略化したもの）。

```js
import { createMcpServer, protectedResourceMetadata, resourceConfigLoader, submitManifest,
  verifyRevocationEvent, Denylist, identityTools } from '@aryuki-dev/mcp-auth';
import { manifest } from './manifest.js';

let state;
function mcp(env) {
  if (state) return state;
  const base = { issuer: env.AUTH_ISSUER, appId: env.APP_ID, serviceCredential: env.SERVICE_CREDENTIAL };
  const config = resourceConfigLoader({ ...base, resource: env.PUBLIC_ORIGIN + '/mcp', ttlSeconds: 30 });
  const denylist = new Denylist();
  const ident = identityTools(base);
  const tools = [
    { name: 'search_notes', description: 'Search your notes.', inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
      handler: async (args, ctx) => searchNotes(env, ctx.token.sub, args.q) },   // ctx.token.sub: 本人のアカウント ID
    ...ident.definitions.map(d => ({ name: d.name, description: d.title, inputSchema: { type: 'object', properties: {} },
      handler: (_args, ctx) => ident.call(d.name, ctx.rawToken) })),
  ];
  state = { config, denylist, server: createMcpServer({ ...base, name: 'Notes', version: '1.0.0', config, tools, denylist }) };
  return state;
}

export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    if (path.startsWith('/.well-known/oauth-protected-resource'))
      return Response.json(protectedResourceMetadata({ config: await mcp(env).config(), issuer: env.AUTH_ISSUER, name: 'Notes' }));
    if (path === '/mcp') return mcp(env).server(request, p => ctx.waitUntil(p));
    if (path === '/.well-known/mcp-auth/events' && request.method === 'POST') {
      const body = await request.text();
      const event = await verifyRevocationEvent(env.SERVICE_CREDENTIAL, body, request.headers.get('x-mcp-auth-signature'));
      if (!event) return new Response(null, { status: 401 });
      if (event.event !== 'grant_narrowed') mcp(env).denylist.add(event.grant_id, event.not_after, event.grant_version);
      return new Response(null, { status: 204 });
    }
    return new Response('Not found', { status: 404 });
  },
  async scheduled(_event, env) {   // マニフェストをコードと同期させる
    const result = await submitManifest({ issuer: env.AUTH_ISSUER, appId: env.APP_ID, serviceCredential: env.SERVICE_CREDENTIAL,
      manifest: manifest(env.APP_ID, env.PUBLIC_ORIGIN + '/mcp') });
    if (result.status >= 300) console.warn('manifest_submission_failed', result.status, result.body?.code);
  },
};
```

`createMcpServer` は `initialize`、`ping`、`tools/list`、`tools/call` に応答し、401 と 403 のチャレンジを返し、トークンで呼べる承認済みツールだけを一覧し、スコープを強制し、状態確認と利用の報告を行います。Worker が複数のインスタンスで動く場合は、取り消された許可を永続的に保存してください（参照実装は D1 に保存しています）。

## 手順 1: 権限を記述する {#manifest}

ケイパビリティマニフェストに、ツールが必要とする権限（スコープ）と、どのツールがどの権限を必要とするかを書きます。

- スコープ名は `<app_id>:<capability>:<action>` です（例: `notes:documents:read`）。
- 標準アクション: `read`、`create`、`update`、`execute`、`share`、`delete`、`admin`。それ以外（`publish`、`redeem` など）はカスタムアクションで分類が必要です。常に管理者の承認が必要です。
- すべてのツールに `title`、`readOnlyHint`、`destructiveHint` が必要です。破壊的なツールには `delete`、`share`、`admin` のいずれかの権限と `status_check: "sync"` が必要です。
- 少なくとも 1 つのスコープを `initial` にします。最初に要求されます。
- 権限の意味を変える（リスクを上げる、非公開データを扱う、下流の利用を増やす）場合は `major` を上げます。本人は再度承認します。
- 任意: `billing_tools: ["status", "usage_history"]` で、読み取り専用の標準 Billing ツールを追加します（手順 6）。
- 任意: `identity_tools: ["profile", "email"]`（どちらか一方でも可）で、標準のアカウント情報ツールを追加します（手順 7）。

標準アクションと、その最低限の分類、リスク、サインインのレベル:

| アクション | 分類 | 最低リスク | サインイン | 代表的なツール |
| --- | --- | --- | --- | --- |
| `read` | read | low（非公開データは medium） | 通常 | 検索、取得 |
| `create` | mutate | medium | 通常 | 作成 |
| `update` | mutate | medium | 通常 | 編集、名前変更 |
| `execute` | consume | medium | 通常 | 利用枠を使う処理の実行 |
| `share` | external-effect | high | 通常 | 公開、招待、送信 |
| `delete` | destructive | high | 2 段階認証 | 削除 |
| `admin` | administrative | critical | 2 段階認証 | 設定、メンバー管理 |

高リスクの権限は、14 日間使われないか最長 90 日で終了し、未確認のクライアント（不明なローカルアプリや自動登録されたクライアント）には提示されません。重大（critical）な権限は、ファーストパーティと確認済みのクライアントにのみ提示されます。

マニフェストの完全な例（スコープ 2 つ、カスタムアクション、Billing、プロフィール）は英語版ガイドの「Step 1」を参照してください。スコープとアクションの文言は同意画面に表示されます。分かりやすい言葉で、英語と日本語の両方を、リンクやマークアップなしで記述します。予約済みスコープ（`<app>:billing:read`、`<app>:profile:read` など）はプラットフォームが生成します。ツールから参照できますが、自分で宣言しないでください。

サービス認証情報で送信します: `POST /v2/auth/mcp-manifest`（`{ client_id, resource, manifest }`）。管理者がリビジョンを確認すると有効になります。承認されていないツールは表示されず、拒否されます。

## 手順 2: リソースを登録する {#register}

管理者がコンソールの **AI agents (MCP)** を開き、V2 App を選び、MCP エンドポイントの URL、表示名、プライバシーポリシーの URL（任意でホームページと利用規約）を入力します。使う場合は個人トークンを有効にし、失効イベントの URL を入力します。最初のマニフェストが承認されたらリソースを有効にします。

## 手順 3: 保護リソースメタデータを返す {#metadata}

`GET /.well-known/oauth-protected-resource/<path>`（とルート）で次を返します。

```json
{ "resource": "https://app.example/mcp", "authorization_servers": ["https://accounts.aryuki.com"],
  "scopes_supported": ["notes:documents:read"], "bearer_methods_supported": ["header"], "resource_name": "Notes" }
```

有効なスコープとツールは `POST /v2/auth/app-config`（`mcp` フィールド）から読み取ります。`offline_access` は記載しません。

## 手順 4: すべてのリクエストを検証する {#verify}

- 検証は MCP ハンドラーの**前**に行います。トークンがない、または無効な場合は **401** `WWW-Authenticate: Bearer resource_metadata="…", scope="<initial のスコープ>"` を返します。
- JWT を `https://accounts.aryuki.com/.well-known/jwks.json` で検証します: `typ at+jwt`、ES256、`iss`、エンドポイントと一致する `aud`、`exp`、`token_use: mcp`。本人は `sub`（UUID）で識別します。
- 必要な権限のないツールには **403** `WWW-Authenticate: Bearer error="insufficient_scope", scope="…"` を返し、必要なスコープをすべて列挙します。権限が終了していた場合は、再承認の案内を `error_description` とツールのエラーに入れます。
- セキュリティを MCP セッションや SSE の再開に頼らず、トークンの期限で開いているストリームを閉じます。
- エージェントのトークンを他のサービスに転送しません。

## 手順 5: 利用の報告と状態確認 {#activity}

- **利用の報告（必須）:** 認可ごとに 1 時間の最初のツール呼び出しが成功したら、`POST /v2/auth/mcp-activity`（`{ client_id, marks: [{ gid, hour, source: "tool" }] }`）を送ります。更新は利用に数えないため、報告がないと無操作期間の上限で接続が終了します。
- **状態確認:** `sync` のツールの前（`cached` のツールは最長 30 秒ごと）に `POST /oauth/introspect`（App ID とサービス認証情報の HTTP Basic）を呼びます。
- **失効イベント（任意）:** イベント URL を登録すると、Aryuki Account が `{ event, grant_id, not_after }` を送ります。署名は `x-mcp-auth-signature: sha256=<HMAC>` で、鍵はサービス認証情報の SHA-256（base64url）です。`not_after` までその認可を拒否します。
- **個人 MCP トークン**（`mcp_pat_…`）は不透明なので、常に introspect します。

## 手順 6: Billing 情報と利用枠の消費 {#billing}

- 本人の AI、メーター、ストレージを使うときは、MCP トークンを `POST /oauth/token`（`grant_type=urn:ietf:params:oauth:grant-type:token-exchange`）で短命の**委任トークン**（RFC 8693）に交換し、それで従来どおり Billing を呼びます。本人が承認した能力だけを持ちます。
- `billing_tools` を使うと、読み取り専用の標準ツールが、この App の利用権、サブスクリプションの状態（価格なし）、AI 利用枠の割合とリセット時刻、AI クレジット、メーター、ストレージ、利用履歴を返します。購入、支払い、引き換え、プラン変更は行いません。

## 手順 7: プロフィールとメールアドレス {#identity}

本人の情報を読む予約済みのプラットフォーム権限が 2 つあり、それぞれ個別に承認されます。

| 有効化 | スコープ（プラットフォームが定義） | 標準ツール | 返す内容 |
| --- | --- | --- | --- |
| `identity_tools: ["profile"]` | `<app_id>:profile:read` | `get_profile` | アカウント ID、ユーザー名、氏名、アバター URL |
| `identity_tools: ["email"]` | `<app_id>:email:read` | `get_email` | 現在のメールアドレス、確認状態 |

- これらのスコープは自分で宣言できません。文言とリスクは固定です。プロフィールにメールアドレスは含まれず、メールアドレスにプロフィールは含まれません。
- 同意画面では **アカウント情報** の下に表示されます。あらかじめ選択されることはなく、本人がそれぞれ選びます。後から有効化しても既存の許可には追加されず、次回の同意で承認されます。
- 値は呼び出しのたびに AuthCenter から取得します: MCP トークンをイントロスペクトします（`POST /oauth/introspect`）。応答の `profile` はプロフィール権限が有効な間だけ、`email` と `email_verified` はメール権限が有効な間だけ含まれます。権限の削除、許可の終了、取り消しは次の呼び出しから反映されます。値をデータベースに保存しないでください。
- `@aryuki-dev/mcp-auth` の `identityTools()` が両方のツールとイントロスペクトを提供します。
- アバター URL は画像の変更時に変わる公開の AuthCenter アドレスで、認証情報を含みません。画像がない場合は `null` です。
- 個人用 MCP トークンにもこれらの権限を付けられます。審査用テスト ID はプロフィール（テスト用の名前、画像なし）のみ許可でき、メールアドレスは許可できません。
- 既存の `whoami` ツールはそのままにしてください。不透明なアカウント ID のみを返します。

## 連携を確認する {#testing}

1. **メタデータ:** `curl https://app.example/.well-known/oauth-protected-resource/mcp` で承認済みスコープが表示されること。`curl -X POST https://app.example/mcp` が `resource_metadata` 付きの 401 を返すこと。
2. **Codex CLI**（最も早いエンドツーエンドの確認）:
   ```
   codex mcp add my-app --url https://app.example/mcp
   codex mcp login my-app
   codex exec "Use my-app: call each tool once and report the results."
   ```
3. **ChatGPT:** 開発者モードでエンドポイントをコネクタまたはアプリとして追加し、接続して承認してから、ツールの利用を依頼します。
4. **Claude Code:** `claude mcp add --transport http my-app https://app.example/mcp` を実行し、ターミナルで `claude mcp login my-app` を実行します。
5. **ライフサイクルの確認:** 10 分以上待ってツールを呼ぶ（自動更新）。接続済みエージェントで権限を 1 つ削除する（そのツールが拒否される）。アクセスを削除する（イベント URL があれば即時、なければ 10 分以内に停止）。個人用トークンを作成して呼び出す。
6. **審査担当者:** ディレクトリの審査には、実際のアカウントではなく、AI エージェント審査を有効にしたテスト ID を渡します（コンソール › AI エージェント（MCP） › 審査用テスト ID）。

テストには架空のデータだけを使います。アクセストークン、リフレッシュトークン、個人用トークン、サービス認証情報をチャット、チケット、ログに貼り付けないでください。

## トラブルシューティング {#troubleshooting}

| 症状 | 原因 | 対処 |
| --- | --- | --- |
| クライアントが `invalid_target` を報告する | リソースが未登録、無効、または URL が異なる | URL（スキーム、ホスト、パス、末尾スラッシュなし）を確認し、マニフェストを承認してリソースを有効化する |
| クライアントがサーバーを検出できない | メタデータがない、または 401 に `resource_metadata` がない | 手順 3 を両方のパスで返し、MCP ハンドラーより前に 401 を返す |
| ツールが表示されない | 承認済みリビジョンにない、またはトークンにスコープがない | 最新のリビジョンを承認し、イントロスペクトで権限を確認する |
| `insufficient_scope` | 権限が許可されていない、削除された、または終了した | 本人が AI アプリから再度承認する |
| 「access was removed」 | 許可が取り消された | 本人が AI アプリから再接続する |
| 数週間後に接続が切れる | 利用の報告がない | 利用の報告（手順 5）を送るか、SDK を使う |
| マニフェストが更新されない | 送信に失敗している | `POST /v2/auth/mcp-manifest` の応答を記録し、下の検証エラーを修正する |
| 同意画面に「Unverified app」と表示される | クライアントが既知クライアントに登録されていない | 不明なローカルアプリでは想定どおり。管理者は公式クライアントを既知の AI クライアントに追加する |

主なマニフェスト検証エラーは英語版ガイドの「Troubleshooting」に一覧があります（エラーコードは共通です）。

## App に接続されたエージェントを確認する {#connections}

バックエンドは、サインイン中の本人がこの App に接続したエージェントを一覧できます: サービス認証情報と本人の App セッショントークンで `POST /v2/auth/mcp-connections`。各項目には、クライアント名、提供元、確認レベル、**アイコン URL**、リダイレクト先ホスト、リソースのエンドポイント、権限、状態、作成日時、最終利用日時が含まれます。App 内でどのエージェントが動いているかを本人に示すために使います。

## 参照実装 {#sample}

`BillingCenter/examples/mcp-sample-app` は、上記の手順をすべて SDK で実装した独立した SubApp の Worker（Sample Notes）です: V2 サインイン、保護リソースメタデータ、`@aryuki-dev/mcp-auth` の `createMcpServer`（検証、承認済みマニフェストによるツールの絞り込み、スコープの強制、状態確認、利用の報告）、カスタム権限アクション、委任トークンによる読み取り専用の Billing ツール、失効イベント、確認用ページ。新しい SubApp はこの構成を参考にしてください。

アカウント全体の Billing 情報（全アプリ、取引、リセットカード）は別の MCP リソース `https://billing.aryuki.com/mcp` で、App とは別に認可されます。

## チェックリスト {#checklist}

- [ ] プライバシーポリシーを公開して入力し、アイコンとホームページを設定した。
- [ ] マニフェストが承認され、破壊的なツールは `sync` の状態確認を使う。
- [ ] 上記の 401 と 403 を返し、すべてのリクエストでトークンを検証する。
- [ ] 利用の報告を送り、Billing の呼び出しには委任トークンだけを使う。
- [ ] プロフィールとメールアドレスを使う場合は、呼び出しのたびにイントロスペクトで取得し、保存しない。
- [ ] 取り消しイベントの URL を登録した。または、削除後最大 10 分の遅延をツールが許容できる。
- [ ] 公開前にテスト環境で AI クライアントを使い、更新、権限の削除、取り消しを含めて確認した。
