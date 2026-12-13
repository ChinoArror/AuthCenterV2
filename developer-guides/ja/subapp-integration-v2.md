# SubApp 連携の全手順（V2）

> 更新日: 2026-12-13。SubApp を Aryuki Account と Billing に接続する完全な手順です。新しい App は常に V2 です。最後の節で Legacy App と変換方法を説明します。

SubApp は Aryuki Account で利用者をサインインさせ（PKCE 付き認可コード）、本人のプロフィールを含む短命のアクセストークンを受け取り、本人が何を使えるかを Billing に問い合わせます。価格、プラン、ギフト、返金は Billing にあり、App の中には持ちません。

## 新（V2）と旧（Legacy）の比較 {#versions}

| | **V2（新しい App）** | **Legacy（旧 App）** |
| --- | --- | --- |
| 登録 | 管理者フォーム **Register an App**（ID、コールバック、アクセスモデル、メーター、ストレージ、サービス認証情報） | 共有シークレットを使う旧来の登録 |
| サインイン | PKCE S256 で `GET /v2/auth/authorize`、バックエンドから `POST /v2/auth/token` | コールバックへ `?token=...` でリダイレクトし、`/api/verify` で検証 |
| トークン | ES256 JWT（`at+jwt`、15 分）。audience は App ID。公開 JWKS で検証可能 | App 向けに発行される HS256 JWT |
| トークン内のプロフィール | `sub` = `uuid`、`username`、`name`、`email`、`email_verified`、`avatar_url` | 同じプロフィール項目 |
| 利用できる人 | Billing: 購入、プラン、ギフト（登録時に選んだアクセスモデル） | Aryuki Account での 1 人ごとの権限 |
| 更新 | バックエンドでのリフレッシュトークンのローテーション。サイレント再認可には `prompt=none` | JWT の期限切れで Aryuki Account へリダイレクト |
| Billing の機能 | AI、メーター、ストレージ、購入リンク、サブスクリプション | 利用不可 |

**新しいものはすべて V2 を使ってください。** Legacy App は管理者が変換するまで変わらず動作します。[Legacy App](#legacy) を参照してください。

## すべての SubApp の基準 {#standards}

1. **人は `uuid` で識別します**（`sub` と同じ値）。ユーザー名、名前、メールアドレスは変わることがありますが、UUID は変わらず、App の変換後も同じです。
2. **トークンのプロフィールを表示します**: 名前、`@ユーザー名`、メールアドレス、写真（`avatar_url`。null の場合があります）。
3. **ID をブラウザーから信用しません。** 本人は、バックエンドで検証したトークンからだけ読み取り、URL パラメーター、ローカルストレージ、フォームの値から読み取りません。
4. **秘密はバックエンドに置きます。** サービス認証情報、アクセストークン、リフレッシュトークンはブラウザーに渡しません。ブラウザーが持つのは、自分の Secure・HttpOnly・ホスト限定のセッション Cookie だけです。
5. **完全一致の HTTPS コールバック。** コールバック URL はすべて正確に登録し、ワイルドカードやオープンリダイレクトを使いません。
6. **サインインのたびに PKCE S256 と `state`** を使い、コードを交換する前に確認します。コードは 1 回限りで、60 秒で期限切れになります。
7. **冪等な書き込み。** Billing への書き込みには操作 ID（英字、数字、`-`、`_`、最大 96 文字）を付け、再試行では同じ ID を使います。
8. **状態コードでエラーを扱います**: 401 は再サインイン、403 は不足しているアクセスを説明、409 は整合、429 と 503 は指定の待ち時間の後に再試行。エラーの本文をそのまま利用者に見せません。
9. **プラットフォーム管理者は introspection の `role: admin` で判別し**、ユーザー名では判別しません。
10. **App の中に価格を持ちません。** 購入、プラン、利用状況は Billing のストアとワークスペースへリンクします。
11. **トークン、認証情報、メールアドレス全体をログに残しません。**
12. **App プロフィール**（アイコン、ホームページ、プライバシーポリシー、利用規約）を最新に保ちます。プライバシーポリシーは MCP リソースを公開する App に必須で、すべての App に推奨します。[プライバシーポリシー要件](privacy-policy-requirements.md)を参照してください。

## 手順 1: App を登録する {#register}

Aryuki Account の管理者が **Applications › Register an App** のフォームで App を登録します（管理者ガイドの「App を登録する」）: App ID、表示名、完全一致のコールバック URL、アクセスモデル（Free、Lifetime purchase、Subscription、Restricted）、リソースメーター（AI、ストレージ、エージェント実行、計算、アイテム、カスタム）、ストレージポリシー ID、この App 専用の **サービス認証情報**。**V2**・**In sync** と表示されたら、Billing の管理者が価格やプランを設定します。

受け取るもの: **App ID**、**サービス認証情報**（Worker のシークレットに保存）、登録済みの **コールバック URL**。

登録後、管理者は App のページで **App プロフィール**を設定します: App アイコン（PNG。AI エージェントの承認画面と Billing ストアに表示）、**プライバシーポリシーの URL**（MCP を公開する App は必須、[要件](privacy-policy-requirements.md)）、任意のホームページと利用規約の URL。本人はエージェントを承認するときに App の説明からこれらのページを開けます。

## 手順 2: SDK をインストールする {#install}

`@aryuki-dev/shared-types`、`@aryuki-dev/auth-sdk`、`@aryuki-dev/billing-sdk`（使う場合は AI やストレージの SDK も）をインストールします。バージョン、レジストリへのアクセス、Workers Builds の設定: [SDK パッケージと SubApp 連携](sdk-packages-and-subapp-integration.md#install)。

## 手順 3: サインインさせる {#sign-in}

1. ランダムな `state` と PKCE の verifier を作り、このブラウザー用にサーバー側（または短命の署名付き Cookie）に保存します。
2. `AuthClient.authorizeUrl(origin, { redirectUri, state, challenge })` へリダイレクトします。これは `GET https://accounts.aryuki.com/v2/auth/authorize?client_id=…&redirect_uri=…&state=…&code_challenge=…&code_challenge_method=S256&response_type=code` を作ります。任意の `prompt`: `select_account`（アカウントを選ぶ）、`login`（アカウントを追加）、`none`（ページを表示しない。誰もサインインしていなければ `login_required`）。
3. コールバックで `state` を確認し、バックエンドからコードを交換します: `exchange({ code, verifier, redirectUri }, { serviceToken })`。これは `grant_type=authorization_code` とヘッダー `x-aryuki-service-authorization: Bearer <サービス認証情報>` で `POST /v2/auth/token` を呼びます。
4. 返されたグラント（`access_token`、`refresh_token`、`expires_in`）をサーバー側に保存し、セッション Cookie を設定します。

本人がこの App を使えない場合、Aryuki Account は App に戻さず、独自の説明ページ（購入、プランが必要、ギフトの準備中、招待制、アクセスの保留）を表示します。

## 手順 4: 本人のプロフィールを読む {#profile}

アクセストークンは次のクレームを持つ JWT です。

| クレーム | 意味 |
| --- | --- |
| `sub`、`uuid` | 本人の永続的な ID。利用者はこの値で管理します |
| `username` | ユーザー名（変わることがあります） |
| `name` | 氏名（なければユーザー名） |
| `email`、`email_verified` | メールアドレス（または null）と確認済みかどうか |
| `avatar_url` | プロフィール写真の URL（または null） |
| `client_id`、`aud` | App ID |
| `sid` | App のセッション（サインインのたびに変わります） |
| `acr`、`amr` | 2 段階認証を完了した場合は `aal2` と `['mfa', …]` |
| `iat`、`exp`、`iss` | 発行時刻、期限（15 分）、発行者 `https://accounts.aryuki.com` |

使う前にバックエンドで検証します。次のどちらかです。

- **ローカルで**、`https://accounts.aryuki.com/.well-known/jwks.json` の公開鍵で検証（ES256、`typ` は `at+jwt`、issuer と audience = App ID）
- **introspection で**: `verifyUserToken({ serviceToken, accessToken })`。`role`（プラットフォーム管理者は `admin`、それ以外は `user`）と同じプロフィール項目も返します。

```js
const identity = await auth.verifyUserToken({ serviceToken: env.SERVICE_CREDENTIAL, accessToken: grant.access_token });
const user = { id: identity.uuid ?? identity.sub, username: identity.username, name: identity.name, email: identity.email, avatar: identity.avatar_url };
```

管理者は `sub` と `uuid` が `admin`、名前が **Admin**、メールアドレスなしでサインインします。

## 手順 5: セッションの維持とサインアウト {#session}

- **リフレッシュ:** `exp` の前にバックエンドから `refresh(refreshToken, requestId, { serviceToken })` を呼びます（`grant_type=refresh_token`。リフレッシュトークンはローテーションするので新しいものを保存し、同時の再試行では同じリクエスト ID を使います）。
- **サイレント再認可:** リフレッシュに失敗したら `prompt=none` でリダイレクトします。本人の Aryuki セッションが有効なら新しいコードを、そうでなければ `login_required` を受け取ります。
- **サインアウト:** `revoke({ scope: 'app' }, options)` でこの App のセッションを終了し、Cookie を消します。
- **複数アカウント:** 利用者は Aryuki Account でアカウントを切り替えられます。`sub` が違えば別人として扱います。詳細: [統一サインインとサイレント更新](unified-login-and-silent-renewal.md)。

## 手順 6: アクセスと Billing {#billing}

- **App を使える人** は、サインイン時（手順 3）に Billing が決めます。App 自身が購入を確認する必要はありません。
- **購入、プラン、利用状況は Billing へ案内します**: `https://billing.aryuki.com/store?app=<App ID>`、`https://billing.aryuki.com/user?view=usage|subscriptions|transactions|apps|storage`。
- 本人の Billing のデータ（利用状況、利用権、サブスクリプション）は本人の Billing セッションに属します。App のトークンで読むのではなく、Billing へのリンクで表示します。

## 手順 7: 任意の機能 {#features}

| 機能 | 使うもの | ガイド |
| --- | --- | --- |
| AI | Billing の AI エイリアス（`AiClient`）。米ドル建ての利用量で請求（1 AI クレジット = 1 米ドル）。`x-aryuki-app-id` を送ります | [エージェントの割り当てとレート制限](api-usage-limits.md) |
| 作業の計測 | Billing のメーター: 予約し、確定または解放（`meter:report`） | [Billing API](https://billing.aryuki.com/dev/docs/ja/api.html) |
| ファイル | ストレージポリシーと添付（`storage:meter`）。ストレージが上限を超えたままの人は、`storageRemovals()` のファイルを削除して解放します | [ストレージと転送の SDK](storage-and-transfer-sdks.md) |
| テストアカウント | 開発者やレビュー担当向けのテスト ID | [テスト ID の連携](test-identity-integration.md) |
| AI エージェント（MCP） | 本人の許可で AI アプリが使う MCP サーバーを公開します。App に接続されたエージェント（名前、アイコン、エンドポイント、権限）は `POST /v2/auth/mcp-connections` で一覧できます | [MCP 連携](mcp-integration-v2.md) |

## 手順 8: 確認して公開する {#go-live}

1. 管理者が App を開き、**Open integration check** を実行します。指摘があれば修正します。
2. テスト: サインイン、リフレッシュ、サインアウト、2 つ目のアカウント、アクセスがないときの案内ページ、各任意機能。
3. 本番のコールバックとシークレット、トークンや認証情報がブラウザーやログに出ないことを確認します。
4. Billing の管理者に App の商品やプランの販売開始を依頼します。

## Legacy App（旧バージョン） {#legacy}

Legacy App は V2 より前に登録された App です。コールバックで JWT を受け取り（`?token=...`）、`/api/verify?app_id=...` で検証し、アクセスは Aryuki Account の 1 人ごとの権限で決まります。トークンは同じプロフィール項目（`uuid`、`username`、`name`、`email`、`avatar_url`）を持ちます。Legacy App は変わらず動作し、そのガイドには **Legacy** と表示されています: [SSO と分析システム](subapp-integration.md)、[OAuth と外部登録](oauth-and-external-registration.md)、[連携のトラブルシューティング](integration-troubleshooting.md)。

**Legacy App を V2 に変換する**

1. App に手順 2〜6 を実装します（バックエンドでの V2 サインイン、`uuid` での利用者管理。値は同じままです）。
2. 管理者が App を開いて **Convert to V2** を選び、影響（権限、永続付与、商品、注文、ストレージ）を確認して確定します。変換は元に戻せません。既存の有料アクセスは維持されます。
3. 手順 8 のとおり連携チェックとテストを行います。
