# Test Identity 連携ガイド

> 更新日: 2026-10-10

テスト用 ID を使うと、エージェント、CLI、ブラウザの自動操作、人間のテスターが、公開済みのサブアプリを一時的に確認できます。テスト用 ID は通常のユーザーではありません。`users` には含まれず、通常のパスワードも持たず、通常のサインインページにも表示されません。

## サインインの流れ

1. 管理者が管理コンソールの Test Access で ID を作成します。
2. 管理コンソールでは、作成時、シークレットの再発行後、または ID の詳細画面から、シークレット全体をコピーできます。
3. エージェントが `name + secret + target_subapp` を `/api/test-auth/exchange` に送ります。
4. Auth Center は 1 回だけ使える `login_url` を返します。有効期間は通常 60 秒です。
5. この URL を開くとテスト用のセッションが作成され、JWT に署名したうえで、選択したサブアプリにリダイレクトされます。
6. テスト用セッションの長さは既定で 30 分で、ID の設定で変更できます。

60 秒の制限は 1 回限りのリンクを使うまでの期限で、テスト用セッションそのものの長さではありません。

## ブラウザでのプレビュー

管理者は、管理コンソールの Test Access でテスト用 ID の **Preview** を有効にできます。有効にすると、次の形式のリンクが表示されます。

```text
https://accounts.aryuki.com/preview#name=<name>&secret=<secret>
```

人間のテスターはこのリンクを開いて **START** を押し、その ID に実際に許可されているアプリから選びます。Preview は CLI の代わりではありません。エージェントや CI は `/api/test-auth/exchange` を呼んで 1 回限りの `login_url` を取得してください。

- シークレットはパスやクエリではなく、URL のフラグメントに含まれます。Preview はサーバーにリクエストを送る前に、アドレスバーからフラグメントを削除します。
- Preview は、HttpOnly・Secure・SameSite=Strict・Path=/preview の専用 Cookie `test_preview_session` を作成します。通常の `sso_session` は上書きしません。
- 一覧に表示されるのは、`allowed_subapps` に含まれる D1 上の有効なアプリだけです。アプリを開くと、既存の JWT コールバックを使って新しいタブで開き、カードは 2 秒後に待機状態に戻ります。サブアプリに Preview 用のルートは不要です。
- Preview や ID を無効にするか、ID を削除すると、Preview のセッションは直ちに拒否されます。シークレットを再発行すると古いリンクは使えなくなりますが、すでに確立したセッションは、設定した有効期限か管理者による取り消しまで有効です。
- Preview のリンク、シークレット、JWT、コールバックのトークンをコミットしたりログに記録したりしないでください。公開のチャット、フロントエンドのコード、Issue にも載せてはいけません。

## 管理コンソールでの操作

管理コンソールの Test Access には、すべての ID が、対象のアプリ、データスコープと付与される権限、状態、有効なセッション数、API の呼び出し数、有効期限とともに一覧表示され、検索と絞り込み（有効、無効、1 日以内に期限切れ）ができます。ID の作成と編集はサイドシートで行います。スコープを選ぶと付与される権限が表示され、非公開データを含むスコープを選ぶには明示的な確認が必要です。各行の操作は、**Activity**（許可されたアプリ、データ権限、セッションごとの API 呼び出し数、シークレットのコピー、実際の利用状況を表示する `/dev/@name` のページ）、**Edit**、**Rotate secret**、**Sign out**（有効なセッションを終了）、**Enable**／**Disable**、**Delete** です。再発行と削除の前には確認があります。新しいシークレットは、作成時と再発行時に 1 回だけ表示されます。

## JWT のフィールドと従来方式との互換性

テスト用の JWT は Auth Center の既存の署名方式を使うため、従来の検証エンドポイントもそのまま使えます。例:

```json
{
  "sub": "test_identity_id",
  "uuid": "test_identity_id",
  "username": "agent-ocr-checker",
  "role": "user",
  "identity_type": "test",
  "test_session": true,
  "allowed_subapps": ["ocr", "paste"],
  "data_scope": "public_read",
  "data_scope_permissions": ["public_read", "private_read"],
  "session_id": "test_session_id"
}
```

通常の JWT には `test_session=true` がありません。古いサブアプリもテストできるよう、`/api/verify` で JWT を検証している従来のサブアプリは、`data_scope` に対応する前でもテスト用 ID を受け入れることができます。新しいサブアプリは、`identity_type`、`test_session`、`allowed_subapps`、`data_scope`、`data_scope_permissions`、`session_id` を**必ず**確認し、バックエンドの API で適用してください。

## データスコープの権限

`data_scope_permissions` には、Auth Center が展開した権限が入ります。公開データの権限には、対応する非公開データの権限が含まれます。`public_read` には `private_read` が含まれますが、`private_write` は含まれません。新しいサブアプリはこの配列を使ってください。古いサブアプリは引き続き `data_scope` を確認しても構いません。

| スコープ | `data_scope_permissions` | アクセスできる範囲 |
| --- | --- | --- |
| `public_read`（既定） | `public_read`、`private_read` | 公開データと実在のユーザーの非公開データを読み取れます。どちらも書き込めません。 |
| `public_write` | `public_read`、`public_write`、`private_read`、`private_write` | 公開データと非公開データの両方を読み書きできます。最もリスクが高いため、短期間だけ使い、重要な操作は監査してください。 |
| `private_read` | `private_read` | 実在のユーザーの非公開データだけを読み取れます。公開データの権限はありません。 |
| `private_write` | `private_read`、`private_write` | 実在のユーザーの非公開データを読み書きできます。公開データの権限はありません。 |

> [!WARNING]
> 既定のスコープ `public_read` にはすでに `private_read` が含まれています。そのため、既定のテスト用 ID でも、`private_read` を判定するアプリでは実在のユーザーの非公開データを読み取れます。テストに必要な最小限のスコープを選び、有効期限を短くし、すべてのバックエンドの API で `data_scope_permissions` を適用してください。

公開データには、全体と公開ページの設定、テンプレート、リソース、一覧、統計、公開状態、ユーザー個人に属さないシステム情報が含まれます。非公開データには、実在のユーザーのコンテンツ、ファイル、メール、貼り付けや OCR の記録、API キーの一覧、個人設定、使用量の詳細が含まれます。

## ミドルウェアの例

```ts
function requireSubappAccess(payload, appId) {
  if (!payload) throw unauthorized();

  if (payload.identity_type === "test" || payload.test_session === true) {
    if (!payload.allowed_subapps?.includes(appId) && !payload.allowed_subapps?.includes("*")) {
      throw forbidden();
    }
    return {
      identityType: "test",
      subjectId: payload.sub,
      role: payload.role,
      dataScope: payload.data_scope || "public_read",
      dataScopePermissions: payload.data_scope_permissions || [payload.data_scope || "public_read"],
      sessionId: payload.session_id
    };
  }

  return { identityType: "user", subjectId: payload.sub || payload.uuid, role: payload.role || "user" };
}

function canReadPrivate(ctx) {
  if (ctx.identityType !== "test") return true;
  return (ctx.dataScopePermissions || []).includes("private_read");
}

function canWritePrivate(ctx) {
  if (ctx.identityType !== "test") return true;
  return (ctx.dataScopePermissions || []).includes("private_write");
}

function canWritePublic(ctx) {
  if (ctx.identityType !== "test") return true;
  return (ctx.dataScopePermissions || []).includes("public_write");
}
```

## API 使用量の報告

テスト用のリクエストの後、新しいサブアプリは Auth Center に使用量を報告できます。

```http
POST /api/test-auth/usage
Authorization: Bearer <subapp_secret_key>
Content-Type: application/json
```

```json
{
  "test_identity_id": "test_identity_id",
  "session_id": "test_session_id",
  "subapp": "ocr",
  "api_path": "/api/ocr/jobs",
  "method": "POST",
  "amount": 1,
  "status_code": 200,
  "metadata": { "route_group": "ocr" }
}
```

`/api/quota/check` と `/api/quota/consume` を使っている古いサブアプリでも、テスト用 ID に対して互換性のあるアクセスと基本的な使用量の記録が行われます。

## 連携のチェックリスト

- [ ] Auth Center の既存の JWT 検証の方法を維持する。
- [ ] `identity_type=test` を検出し、このアプリが `allowed_subapps` に含まれているか確認する。
- [ ] 公開・非公開の API で `data_scope` と `data_scope_permissions` を適用する。
- [ ] ユーザーの資産と業務データを変わらない `uuid`／`sub` に結び付ける。名前とメールアドレスは表示用。
- [ ] `private_write` の操作を監査する。
- [ ] 管理コンソールにテストの利用状況が表示されるよう、`/api/test-auth/usage` に報告する。

## V2.4 との互換性について

既存の Test Access の CLI による交換と Preview は、互換性のためのインターフェースです。CLI は `login_url` を返し、Preview が無効でも使えます。上限の値は、null（無制限）・0・正の値の区別を保ちます。Billing のテスト使用量と、アプリ単位の V2 グラントは、別の段階で導入します。合成の ID を使い、例やログに資格情報を含めないでください。
