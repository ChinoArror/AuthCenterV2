# SSO と分析システム（Cloudflare Workers）

> **Legacy（旧バージョン）。** このガイドは Legacy App 向けです。新しい App は V2 を使います。[SubApp 連携の全手順](subapp-integration-v2.md)を参照してください。

> 更新日: 2026-10-10。このガイドには過去の例が残っており、順次更新中です。**新しいサブアプリは[統合サインインとサイレント更新](unified-login-and-silent-renewal.md)から始めてください。** 従来の `?token=...` によるコールバックと `/api/verify?app_id=...` は引き続き使えます。JWT の有効期限が切れたら、ブラウザを Auth Center にリダイレクトし、有効な Cookie によるサイレント更新を行ってください。Auth Center がサブアプリ自身の Cookie を直接更新することはできません。

Cloudflare Workers、D1、Workers Analytics Engine で構築した、SSO と分析をまとめて提供するシステムです。

## 前提条件と初期設定

[Wrangler](https://developers.cloudflare.com/workers/wrangler/install-and-update/) をインストールし、Cloudflare アカウントを用意します。**新規**にデプロイする場合は、D1 データベースを作成し、生成された ID を `wrangler.toml` に記入して、リポジトリの現在のスキーマとマイグレーションを適用してから、ビルドしてデプロイします。

```bash
npx wrangler d1 create sso-db
npx wrangler d1 execute sso-db --local --file=./schema.sql
npx wrangler d1 execute sso-db --remote --file=./schema.sql
npm install
npm run build
npx wrangler deploy
```

既存の本番データベースに初期化用の SQL を確認せずに再適用しないでください。マイグレーションは現在の README の手順に従ってください。上記は過去の手順の例です。

## 管理 API の例

過去の管理 API の一部は、`ADMIN_USERNAME` と `ADMIN_PASSWORD` による Basic 認証を使います。これらのシークレットはサーバー側にのみ置いてください。管理者アカウントも登録済みのアプリで SSO を使えます。認可の判断には JWT の `role` を使うのが正しい方法です。

```bash
curl -X POST https://<auth-center>/admin/apps \
  -u admin:<password> -H 'Content-Type: application/json' \
  -d '{"app_id":"english-assistant","app_name":"English Assistant","callback_url":"https://app.example.com/callback","secret_key":"<app-secret>"}'

curl -X POST https://<auth-center>/admin/users \
  -u admin:<password> -H 'Content-Type: application/json' \
  -d '{"username":"johndoe","name":"John Doe","password":"<password>","cookie_expiry_days":7}'
```

現在、アプリ、ユーザー、権限の管理は管理コンソールで行います。Basic 認証の資格情報やアプリのシークレットをフロントエンドのコードに含めないでください。

## サブアプリのサインインとトークンの検証

サブアプリで資格情報を入力させるのではなく、統合ガイドで説明している共通のサインイン URL を使ってください。過去の `POST /login` の応答には、`token`／`jwt`、`uuid`、`user_id`、`name`、`username`、任意の `avatar_url`、タイムスタンプが含まれます。その JWT には `sub`、`uuid`、`user_id`、`name`、`username`、`email`、`email_verified`、`role`、`status`、任意の `avatar_url`、`exp` が含まれます。

`name` と `username` は表示用です。古いサブアプリの中には `name === "admin"` で判定するものが残っていますが、**新しいサブアプリは `role === "admin"` または `role === "user"` を使ってください**。従来の判定との混同を避けるため、Auth Center では大文字・小文字を問わず `admin` を含む名前で登録できません。`avatar_url` がある場合は、Auth Center のアバター用エンドポイントへの完全な URL です。

ユーザーの資産、業務データ、利用枠、監査ログ、分析データはすべて Auth Center の `uuid` または JWT の `sub` に結び付け、名前、メールアドレス、OAuth の ID は使わないでください。削除されたアカウントと、後から作られた同じ表示名のアカウントがデータを共有することがあってはなりません。

確実に検証するには、`Authorization: Bearer <jwt>` を付けて `GET https://accounts.aryuki.com/api/verify?app_id=<APP_ID>` を呼びます。一時停止中のアカウントや、アプリの権限がないアカウントは拒否されます。重要な操作の前にはトークンの有効期限と現在の権限を確認し、期限切れのセッションは統合ガイドの説明どおり Auth Center にリダイレクトしてください。

## 分析とユーザー自身による管理

サブアプリは `POST /api/track` に `app_id`、`uuid`、`event_type`、任意の `duration_seconds` を送信できます。Auth Center は国を記録し、リクエストからデバイスとブラウザの情報を判定します。使用量や分析のデータは、可能な場合は非同期で送信してください。

ユーザーは、プロフィール、メールアドレス、パスワード、パスキー、プロバイダーとの連携、デバイスを Auth Center のユーザーセンターで管理します。サブアプリから `https://accounts.aryuki.com/user/<user_uuid>` への **Auth** リンクを表示できます。UUID は検証済みの JWT のものを使ってください。

## サインアウトの連携

サインアウトするときは、まずサブアプリ**自身**のセッションを消去します。Auth Center の SSO の Cookie も消去するには、次の URL に移動します。

```text
https://accounts.aryuki.com/logout?redirect=<URL_ENCODED_RETURN_URL>
```

ブラウザやバックエンドから Auth Center の Cookie を実際に送れる場合は、その Cookie を付けて `POST https://accounts.aryuki.com/api/logout` を呼ぶこともできます。別サイトにあるサブアプリのバックエンドは、Auth Center のホスト限定の Cookie を持って**いません**。サブアプリの Cookie ヘッダーを転送すれば Auth Center からもサインアウトできる、と考えないでください。確実なのはリダイレクトによる方法です。Auth Center からサインアウトしないと、SSO のセッションが有効な間は、権限のある別のアプリでサイレントにサインインされることがあります。

## 過去の連携例

古いコールバックは `?token=<jwt>` を受け取ります。サブアプリはコールバックのルートでトークンを受け取り、`/api/verify?app_id=...` で検証してセッションを作成し、自身のダッシュボードにリダイレクトします。トークンを含む URL はログに記録しないでください。Worker の背後で動く React の SPA では、コールバックのルートがアプリのフロントエンドのファイルにフォールバックするようにしてください。詳しくは[連携のトラブルシューティング](integration-troubleshooting.md)を参照してください。

保護されたバックエンドのリクエストでは毎回、検証済みのセッションを必須とし、正しいアプリの権限を確認し、データを `sub`／`uuid` に結び付けてください。JWT の有効期限が切れたら、エラーを表示するだけでなく、サイレント更新のリダイレクトを行ってください。こうすることで従来のコールバックの仕組みを保ったまま、Auth Center のセッションが有効な間にユーザーに資格情報の再入力を求めずに済みます。

## V2.4 との互換性について

アプリが V2 の受け入れ確認に合格するまでは、従来のリダイレクトと検証の取り決めを使い続けてください。V2 の BFF は、アプリに結び付いた認可コードを交換し、更新用の資格情報をサーバー側に保存します。コールバック URL は、ドメインごとに完全一致で登録しておいてください。
