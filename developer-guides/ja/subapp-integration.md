# SSO と分析システム（Cloudflare Workers）

> 更新日：2026-10-10。このガイドは以前の例を保持しており、更新中です。**新しいサブアプリでは、[統合サインインとサイレント更新](unified-login-and-silent-renewal.md)から始めてください。** 旧式の`?token=...`コールバックおよび`/api/verify?app_id=...`は継続サポートされています。JWTが有効期限を過ぎた場合、ブラウザをAuth Centerにリダイレクトし、その有効Cookieを使ってサイレント更新します。Auth Center はサブアプリ自身の Cookie を直接更新できません。

これはCloudflare Workers、D1、およびWorkers Analytics Engineに基づく中央化されたSSO と分析システムです。

## 前提条件と初期設定

[Wrangler](https://developers.cloudflare.com/workers/wrangler/install-and-update/)をインストールし、Cloudflareアカウントを作成してください。**新しいデプロイの場合**、D1データベースを作成し、生成されたIDを`wrangler.toml`に保存し、現在のリポジトリスキーマおよびマイグレーションを適用した後、ビルドおよびデプロイを行います：

```bash
npx wrangler d1 create sso-db
npx wrangler d1 execute sso-db --local --file=./schema.sql
npx wrangler d1 execute sso-db --remote --file=./schema.sql
npm install
npm run build
npx wrangler deploy
```

既存の生産データベースに初期化SQLを無理に再適用しないでください。現在のREADMEのマイグレーション指示に従ってください。上記の以前のコマンドは参考例です。

## 管理 API の例

一部の以前の管理APIエンドポイントは`ADMIN_USERNAME`および`ADMIN_PASSWORD`でBasic Authを使用しています。これらのシークレットはサーバー側に保持してください。管理者アカウントは登録アプリに対してSSOを利用できます。JWT `role`は正しい認証シグナルです。

```bash
curl -X POST https://<auth-center>/admin/apps \
  -u admin:<password> -H 'Content-Type: application/json' \
  -d '{"app_id":"english-assistant","app_name":"English Assistant","callback_url":"https://app.example.com/callback","secret_key":"<app-secret>"}'

curl -X POST https://<auth-center>/admin/users \
  -u admin:<password> -H 'Content-Type: application/json' \
  -d '{"username":"johndoe","name":"John Doe","password":"<password>","cookie_expiry_days":7}'
```

管理ダッシュボードは、現在のアプリ、ユーザー、および権限管理の方法です。フロントエンドコードにBasic Auth認証情報やアプリシークレットを含めないでください。

## サブアプリのサインインとトークン検証

統合ガイドに記載された中央ログインURLを使用し、サブアプリ内で認証情報を収集しないでください。以前の`POST /login`レスポンスには`token`/`jwt`、`uuid`、`user_id`、`name`、`username`、任意の`avatar_url`、およびタイムスタンプが含まれます。そのJWTには`sub`、`uuid`、`user_id`、`name`、`username`、`email`、`email_verified`、`role`、`status`、任意の`avatar_url`、および`exp`が含まれます。

`name` および `username` は表示用に使用されます。一部の古いサブアプリは `name === "admin"` を認識しますが、**新しいサブアプリは `role === "admin"` または `role === "user"` を使用する必要があります**。Auth Centerは、レガシーセキュリティチェックを混乱させないため、登録名に `admin` を含むものを一切許可しません。`avatar_url` が提供された場合は、Auth Centerのアイコンエンドポイントへの完全なURLです。

ユーザーが所有する資産、ビジネスデータ、クォータ、監査ログ、および分析行は、Auth Centerの `uuid` または JWT の `sub` でキー付けなければなりません。名前、メールアドレス、または OAuth ID ではなく、削除されたアカウントとその後に作成された同じ表示名を持つアカウントはデータを共有してはなりません。

認証のための信頼性を確保するには、`Authorization: Bearer <jwt>` を用いて `GET https://accounts.aryuki.com/api/verify?app_id=<APP_ID>` を呼び出してください。一時停止されたアカウントまたはアプリの許可が欠落している場合は拒否されます。センシティブな操作前にトークンの有効期限と現在の許可を確認し、有効期限切れのセッションはAuth Centerへリダイレクトしてください。Auth Centerの統合ガイドに従ってください。

## 分析とユーザーのセルフサービス

サブアプリは、`app_id`、`uuid`、`event_type`、およびオプションで `duration_seconds` を `POST /api/track` に報告できます。Auth Centerは国を記録し、リクエストからデバイス／ブラウザ情報を導出します。適切な場所では、使用状況および分析を非同期で送信してください。

ユーザーはAuth Centerのユーザー中心でプロフィール、メール、パスワード、パスキーやプロバイダーの紐づけ、デバイスを管理できます。サブアプリは **認証** リンクを `https://accounts.aryuki.com/user/<user_uuid>` に提供できます。JWT を検証した UUID を使用してください。

## サインアウトの連携

セッションを終了する際は、まずサブアプリの **自身の** セッションをクリアしてください。Auth Centerの SSO Cookieをクリアするには、次へ移動してください：

```text
https://accounts.aryuki.com/logout?redirect=<URL_ENCODED_RETURN_URL>
```

オルは、ブラウザまたはバックエンドコンテキストが実際にトークンを送信できる場合、Auth CenterのCookieを伴って`POST https://accounts.aryuki.com/api/logout`を呼び出してください。クロスサイトサブアプリバックエンドは、Auth Centerのホスト限定Cookieを自動的に持たないため、サブアプリのCookieヘッダーを転送するだけでユーザーを中央でログアウトするという前提は成り立ちません。リダイレクトベースの方法は、信頼できるブラウザフローです。中央ログアウトがない場合、別の認証されたアプリが静的に入力できる可能性があります。SSOセッションが有効であるため、ユーザーが認証されたままにします。

## 以前の連携例

旧式のカバーストは`?token=<jwt>`を受け入れます。サブアプリはそのカバーストルートでトークンを受け取り、`/api/verify?app_id=...`を介して検証し、ローカルセッションを構築し、自身のダッシュボードにリダイレクトします。トークンを含むURLをログに記録しないでください。React SPAがワーカーの背後に実行されている場合、カバーストルートはアプリのフロントエンド資産にフォールバックする必要があります。詳細は[統合トラブルシューティング](integration-troubleshooting.md)を参照してください。

保護されたバックエンドリクエストごとに、検証済みセッションを必要とし、正しいアプリ許可を確認し、`sub`/`uuid`でキーデータを暗号化する。JWTが有効期限を過ぎた場合、単にエラーメッセージを表示するのではなく、サイレント更新リダイレクトを実行する。これにより、ユーザーがAuth Centerのセッションが依然として有効である間、認証情報を入力する必要なく、既存のキャリブレーションプロトコルを維持する。

## V2.4互換性に関する注意

既定のリダイレクトを継続し、契約を確認するまで待つ。アプリがV2受入れを通過するまで待つ。V2 BFFはアプリに紐づくコードを交換し、サーバー側にリフレッシュ認証情報を保存する。各ドメインごとに正確なCallback登録を維持する。
