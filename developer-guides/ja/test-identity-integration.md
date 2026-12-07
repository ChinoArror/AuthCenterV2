# テスト ID 連携ガイド

> 更新日: 2026-10-10

テストアイデンティティは、エージェント、CLI、ブラウザ自動化、および人間が公開されたサブアプリを一時的に確認するために使用されます。これらは通常のユーザーではありません：`users`に表示されず、通常のパスワードを持たず、通常のログインページに存在しません。

## ログインフロー

1. 管理者はダッシュボード > テストアクセスからアイデンティティを作成します。
2. ダッシュボードは、作成時、回転後、またはアイデンティティの詳細からフルシークレットをコピーできます。
3. エージェントは`name + secret + target_subapp`を`/api/test-auth/exchange`に送信します。
4. Auth Centerは、通常60秒以内で使用可能な一時的な`login_url`を返します。
5. URLを開くと、テストセッションが開始され、JWTが署名され、選択されたサブアプリへリダイレクトされます。
6. テストセッションはデフォルトで30分とし、アイデンティティの設定で変更可能です。

60秒の制限は、一時リンクの消費にのみ適用され、テストセッション自体には適用されません。

## ブラウザプレビュー

管理者はダッシュボード > テストアクセスで**プレビュー**を有効にできます。ダッシュボードは以下のようなリンクを提供します：

```text
https://accounts.aryuki.com/preview#name=<name>&secret=<secret>
```

人間のテスト者がそれを開き、「スタート」を押して、アイデンティティが実際に許可しているアプリから選択できます。プレビューはCLIを置き換えるものではありません：エージェントおよびCIは`/api/test-auth/exchange`を呼び出して一時的な`login_url`を取得すべきです。

- シークレットはURLフラグメントにあり、パスまたはクエリパラメータにはありません。プレビューはサーバーリクエスト前にアドレスバーからフラグメントを削除します。
- プレビューはHttpOnly、Secure、SameSite=Strict、Path=/previewの設定を持つ別々の`test_preview_session`Cookieを作成します。通常の`sso_session`を上書きしません。
- `allowed_subapps`内にのみ有効なD1アプリがリスト表示されます。アプリを開く際は既存のJWTキャリブを新しいタブで使用し、カードは2秒後に待機状態に戻ります。サブアプリにはPreviewルートの必要はありません。
- Previewの有効化またはアイデンティティの無効化、またはその削除は、Previewセッションを即座に拒否します。シークレットを回転させると、既存のリンクは無効になりますが、設定された有効期限または管理者によるリボケーション前に既に確立されたセッションは影響を受けません。
- Previewリンク、シークレット、JWT、またはキャリブトークンをコミットまたはログに記録せず、公開チャット、フロントエンドコード、またはイシューに配置しないこと。

## ダッシュボード制御

ダッシュボード > テストアクセスを使用して、アイデンティティの作成、有効化、無効化、削除、または編集を行います。詳細ページは`/dev/@name`であり、許可されたアプリ、データ権限、APIセッションごとの制限、シークレットコピー制御、および実際の活動を表示します。ダッシュボード > 登録は登録コードの詳細ダイアログを開き、そのアプリ権限、Cookie有効期間、使用状態、およびユーザー情報を表示します。センシティブな確認および編集ダイアログはダッシュボードヘッダーの上に配置され、モバイル端末ではダイアログのみスクロールします。

## JWTフィールドおよび旧バージョン互換性

テストJWTは既存のAuth Center署名スキームを使用するため、旧バージョンの検証エントリポイントは依然として利用可能です。たとえば：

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

通常のJWTには`test_session=true`が含まれません。旧バージョンのサブアプリをテストするため、`/api/verify`でJWTを検証するためのレガシーサブアプリは、`data_scope`を理解する前にテストアイデンティティを承認できます。新規サブアプリは**必須**で、`identity_type`、`test_session`、`allowed_subapps`、`data_scope`、`data_scope_permissions`、および`session_id`を検証し、バックエンドAPIにそれらを強制的に適用する必要があります。

## データスコープ権限

`data_scope_permissions` はAuth Centerの拡張権限を含む。公開権限には同等のプライベート権限が含まれる：`public_read` は `private_read` を含むが、`private_write` は含まない。新規サブアプリは配列を使用すべきであり、旧版サブアプリは `data_scope` を依然として参照できる。

| スコープ | `data_scope_permissions` | アクセス |
| --- | --- | --- |
| `public_read`（既定） | `public_read`、`private_read` | 公開データと実ユーザーのプライベートデータを読み取れます。書き込みはできません。 |
| `public_write` | `public_read`、`public_write`、`private_read`、`private_write` | 公開データとプライベートデータを読み書きできます。最もリスクが高いため、短時間だけ使い、重要な操作は監査してください。 |
| `private_read` | `private_read` | 実ユーザーのプライベートデータだけを読み取れます。公開データの権限はありません。 |
| `private_write` | `private_read`、`private_write` | 実ユーザーのプライベートデータを読み書きできます。公開データの権限はありません。 |

> [!WARNING]
> 既定のスコープ `public_read` には `private_read` が含まれます。そのため、既定のテスト ID でも、`private_read` を受け入れる App では実ユーザーのプライベートデータを読み取れます。テストに必要な最小限のスコープを選び、有効期限を短くし、すべてのバックエンド API で `data_scope_permissions` を確認してください。

公開データにはグローバルおよび公開ページ設定、テンプレート、リソース、リスト、統計、公開ステータス、およびユーザー以外のプライベートシステム情報が含まれる。プライベートデータには実ユーザーのコンテンツ、ファイル、メール、ペーストまたはOCR記録、APIキー一覧、個人設定、および使用履歴が含まれる。

## ミドルウェア例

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

## API使用報告

テストリクエスト後、新規サブアプリはAuth Centerに使用報告を送信できる：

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

`/api/quota/check` および `/api/quota/consume` を使用する旧版サブアプリは、テスト識別子および基本的な使用ログ記録のために互換性のあるアクセスを受ける。

## インテグレーションチェックリスト

- [ ] Auth CenterのJWT検証パスを維持する。
- [ ] `identity_type=test` を検出し、このアプリに対して `allowed_subapps` を確認する。
- [ ] `data_scope` および `data_scope_permissions` を公開/プライベート API に対して強制的に適用する。
- [ ] 経営データおよびユーザー資産は、安定した `uuid`/`sub` によって保護され、名前およびメールアドレスは表示のみとする。
- [ ] `private_write` の操作を監査する。
- [ ] `/api/test-auth/usage` を報告するようにするため、ダッシュボードがテスト活動を表示できるようになる。

## V2.4互換性に関する注意

現在のテストアクセス CLI およびプレビューパスは互換性インターフェースであり、CLI は login_url を返し、プレビューがオフになっても継続して利用可能である。制限値は null / 零 / 正の値を保持する。利用料金のテスト使用およびアプリスコープの V2 授与は別途展開項目である。合成識別子を使用し、例やログに認証情報を含めない。
