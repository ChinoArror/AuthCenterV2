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

## 手順 1: 権限を記述する {#manifest}

ケイパビリティマニフェストに、ツールが必要とする権限（スコープ）と、どのツールがどの権限を必要とするかを書きます。

- スコープ名は `<app_id>:<capability>:<action>` です（例: `notes:documents:read`）。
- 標準アクション: `read`、`create`、`update`、`execute`、`share`、`delete`、`admin`。それ以外（`publish`、`redeem` など）はカスタムアクションで分類が必要です。常に管理者の承認が必要です。
- すべてのツールに `title`、`readOnlyHint`、`destructiveHint` が必要です。破壊的なツールには `delete`、`share`、`admin` のいずれかの権限と `status_check: "sync"` が必要です。
- 少なくとも 1 つのスコープを `initial` にします。最初に要求されます。
- 権限の意味を変える（リスクを上げる、非公開データを扱う、下流の利用を増やす）場合は `major` を上げます。本人は再度承認します。
- 任意: `billing_tools: ["status", "usage_history"]` で、読み取り専用の標準 Billing ツールを追加します（手順 6）。
- 任意: `identity_tools: ["profile", "email"]`（どちらか一方でも可）で、標準のアカウント情報ツールを追加します（手順 7）。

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
- [ ] 公開前にテスト環境で AI クライアントを使って確認した。
