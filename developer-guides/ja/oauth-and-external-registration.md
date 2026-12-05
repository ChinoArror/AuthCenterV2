# OAuthの統合および外部登録

> 更新日: 2026-10-10。旧ガイドは更新中であり、新規サブアプリは[X Unified sign-in and silent renewal](unified-login-and-silent-renewal.md)から始めるべき。

Auth CenterはGitHub、Google、メール、パスキーより中央に処理を行う。サブアプリはOAuth認証コード、プロバイダートークン、メールパスワード、またはTurnstileトークンの処理をしなければならない。

## 変更なしのサブアプリ契約

1. ユーザーを`https://accounts.aryuki.com/login?app_id=<app_id>&redirect=<callback_url>`へ送信する。カスタムはアプリの設定されたカスタムオリジンおよびパスと一致する必要がある。
2. Auth Centerは、サインイン後に`token`をカスタムに付与する。JWTの有効期限およびアプリ許可をAuth Centerの`/api/verify?app_id=...`で検証し、その後にローカルセッションを確立する。
3. すべてのユーザー資産、データ、記録をJWT `sub`/`uuid`と紐づけする。メール、ユーザー名、フルネーム、またはGitHub/Google IDを所有権キーとして使用しない：これらの表示フィールドは変更または再利用される可能性がある。
4. 新規サブアプリは`jwt.role`を`admin`/`user`に使用し、`username === "admin"`は使用しない。JWTは`email`、`email_verified`、および`avatar_url`を含む。`auth_provider`は現在のサインイン方法を識別する（例：`email`、`github`、または`google`）。

## サインインおよび登録

- 既にリンクされたGitHub/Googleアイデンティティは、ウェルカムページなしでサインインし、サブアプリへ戻る。
- リンクされていないアイデンティティは`/welcomenewuser`へ入力し、Auth Centerはメール、外部登録スイッチ、デフォルト許可、および必要に応じてTurnstileを検証する。サブアプリはこれらのステップを実行しない。
- プロバイダーの認証済みメールアドレスが既存アカウントに属する場合、ユーザーはそのアカウントの制御権を証明する必要があり、同じUUIDにプロバイダーをリンクする前にその操作を実行する。一致するメールアドレスでアカウントを自動で統合しない。
- 新規OAuthアカウントは、登録時に設定されたデフォルトアプリ許可を受ける。ターゲット`app_id`が許可されていない場合、Auth Centerはそのアプリに対して使用可能なCallbackを発行しない。
- 管理者は統計ページで実際の日次または月次外部登録トレンドを確認できる。これらは訪問分析とは別途存在する。

## Google設定

Google Web OAuthクライアントの承認済みリダイレクトURIは`https://accounts.aryuki.com/api/google/callback`。`GOOGLE_OAUTH_CREDENTIALS`という1つのWorkerシークレットを優先して使用し、その中に`{"client_id":"...","client_secret":"..."}`を含める。または、`GOOGLE_CLIENT_ID`と`GOOGLE_CLIENT_SECRET`を別々に設定することも可能。GoogleおよびGitHubのボタンは常に表示される。プロバイダーが準備されていない場合はサーバー側の認証情報を修正する。誕生日データはPeople APIの追加認可が必要であり、その認可がない場合は空である。

2026-09-30で古いGitHub/Googleバインディングがクリアされた。既存アカウントはプロフィール内の「他のアカウントを紐づける」経由で再紐づけを行う必要がある。古い`/:uuid/ssoconnect`および`/sso-binding`リンクは廃止された。サブアプリはプロバイダー固有のログインロジックを必要とせず、JWTが期限切れになったらAuth Centerにリダイレクトする。

## V2.4互換性に関する注意

既定のリダイレクトを継続し、契約を確認するまで待つ。アプリがV2受入れを通過するまで待つ。V2 BFFはアプリに紐づくコードを交換し、サーバー側にリフレッシュ認証情報を保存する。各ドメインごとに正確なCallback登録を維持する。
