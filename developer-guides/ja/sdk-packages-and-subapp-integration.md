# SDK パッケージとサブアプリの連携

## アプリのバージョンと V2 への移行

新しいアプリは **Register an App**（V2 アプリとして登録）から登録します。登録時に、完全一致で照合される HTTPS コールバック URL、販売モデル、リソースメーター、独自商品の有無、ストレージを使う場合は Billing のストレージポリシーを指定します。アプリ固有のサービス資格情報は Workers Secrets に保存してください。認可には PKCE（S256）付きの認可コードフローと `app:session` スコープを使います。ストレージの計量には、検証済みのサービス ID と `storage:meter` スコープも必要です。

既存のアプリは、管理者が移行するまでレガシーアプリのままです。**Convert to V2** を開く前に、サブアプリ側の SDK、コールバック、サーバー側でのトークン更新、Billing 連携を V2 に対応させてください。参考情報として表示されるアプリ連携チェックと移行プレビューを確認します。Billing の確認待ちの間は、レガシーのアクセス権とカウンターが引き続き正となります。原因を修正したら、同じ移行コマンドを再実行してください。Billing が確認した後はアプリは V2 のままとなり、設定の更新や V2 対応コードへのロールバックは引き続き可能です。

アプリ ID、ユーザー UUID、過去の権限、検証済みの永続的な利用権は移行後も保持されます。過去の権限があるだけでは有料の利用権にはなりません。V2 の商用アクセスの許可と使用量の計量は Billing が行います。各アプリの切り替え時には、通常のサインイン、既存利用者への継続提供、セッションの取り消し、バックグラウンドでのトークン更新を確認してください。

7 つのパッケージは、非公開の `aryuki-dev` GitHub Packages レジストリ（`https://npm.pkg.github.com`）で配布しています。バージョンは固定してください。Auth、Billing、Storage は `0.1.0-alpha.3`、AI は `0.1.0-alpha.2`、Shared Types、Transfer Client、Storage Vue は `0.1.0-alpha.1` です。

| パッケージ | 用途 | 依存する Aryuki パッケージ |
| --- | --- | --- |
| [@aryuki-dev/shared-types](https://github.com/orgs/aryuki-dev/packages/npm/package/shared-types) | 2 種類のトランスポート、セッションとストレージの型、HTTP エラー | なし |
| [@aryuki-dev/auth-sdk](https://github.com/orgs/aryuki-dev/packages/npm/package/auth-sdk) | PKCE、グラント交換、トークン更新、取り消し、Test Access | shared-types |
| [@aryuki-dev/billing-sdk](https://github.com/orgs/aryuki-dev/packages/npm/package/billing-sdk) | 使用量、利用権、ストレージ計量、Checkout とカスタマーポータル | shared-types |
| [@aryuki-dev/ai-sdk](https://github.com/orgs/aryuki-dev/packages/npm/package/ai-sdk) | 一括生成と SSE ストリーミング | shared-types |
| [@aryuki-dev/storage-sdk](https://github.com/orgs/aryuki-dev/packages/npm/package/storage-sdk) | サブアプリのファイルセッション、R2 バインディング、S3 アダプター | shared-types、billing-sdk |
| [@aryuki-dev/transfer-client](https://github.com/orgs/aryuki-dev/packages/npm/package/transfer-client) | ブラウザの転送キュー、マルチパートの進捗表示と再開 | shared-types |
| [@aryuki-dev/storage-vue](https://github.com/orgs/aryuki-dev/packages/npm/package/storage-vue) | Vue 用アップロードキューとスタイル | Vue 3.5（peer dependency） |

## インストール

アプリの取り消しにはスコープ `app` を使います。Checkout とカスタマーポータルは、Billing のブラウザオリジン上で `BillingBrowserClient` から呼び出します。サーバー側のストレージ処理には、添付ファイルのライフサイクル用メソッドを使います。

プロジェクトの `.npmrc` にパッケージのスコープを追加し、`read:packages` 権限とパッケージへのアクセス権を持つ GitHub のクラシック PAT で認証します。組織で SSO を使っている場合は、トークンを SSO 用に承認してください。

```ini
@aryuki-dev:registry=https://npm.pkg.github.com
```

PowerShell:

```powershell
npm.cmd login --scope=@aryuki-dev --auth-type=legacy --registry=https://npm.pkg.github.com
npm.cmd install --save-exact @aryuki-dev/shared-types@0.1.0-alpha.1 @aryuki-dev/auth-sdk@0.1.0-alpha.3 @aryuki-dev/billing-sdk@0.1.0-alpha.3
```

Git Bash:

```bash
npm login --scope=@aryuki-dev --auth-type=legacy --registry=https://npm.pkg.github.com
npm install --save-exact @aryuki-dev/shared-types@0.1.0-alpha.1 @aryuki-dev/auth-sdk@0.1.0-alpha.3 @aryuki-dev/billing-sdk@0.1.0-alpha.3
```

Cloudflare Workers Builds でビルドする場合は、ビルドシークレット `GITHUB_PACKAGES_TOKEN`（値は `<READ_PACKAGES_PAT>`）を追加し、ロックファイルと、次の変数参照を含む `.npmrc` をコミットします。

```ini
@aryuki-dev:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${GITHUB_PACKAGES_TOKEN}
```

## サブアプリを接続する

1. アプリ ID、完全一致の HTTPS コールバック URL、オーディエンスを登録し、サブアプリの Worker に専用のサービス資格情報を用意します。ストレージを使うアプリは、登録で指定した Billing のストレージポリシーが作成されるまで **Waiting for Billing**（Billing の確認待ち）のままです。Billing の **Storage → Create policy** でポリシーを作成してから、Auth Center のアプリ詳細ページで **Retry Billing sync** を選んでください。
2. PKCE（S256）で `AuthClient.authorizeUrl(origin,{redirectUri,state,challenge})` を使います。`exchange({code,verifier,redirectUri},options)` を呼ぶ前に `state` を検証してください。BFF は返された `SessionGrant` をサーバー側に保存し、ブラウザには Secure・HttpOnly でホスト限定の Cookie だけを設定します。
3. 同時に発生した再試行には同じリクエスト ID を付けて `refresh(refreshToken,requestId,options)` を呼び、サインアウト時は `revoke({scope},options)` を呼びます。スコープとオーディエンスは `verifyUserToken(options,scope?)` と `getAppConfig(options)` で確認できます。イントロスペクションの結果には `role` も含まれます。プラットフォームの管理者は `admin`（すべてのアプリを既定で利用でき、`sub` は `admin`。AI とストレージの上限は Owner が Billing で設定します）、それ以外は `user` です。管理者の判定にはユーザー名ではなく `role` を使ってください。alpha.3 の TypeScript の型にはまだこのフィールドがありませんが、応答には含まれています。CLI の Test Access は `exchangeTestAccess({name,secret,targetSubapp?},options)` を、レガシークライアントは `verifyLegacy(token,options)` を使います。
4. Billing のアカウントデータは、本人の Billing セッションに属します。`usage(options)`、`entitlements(options)`、`subscriptions(options)` が受け付けるのは、Billing のブラウザセッションか Billing クライアント向けに発行されたトークンだけです。アプリのユーザートークンは、アプリのサービス資格情報を添えても `authentication_required` で拒否されます。これらの情報は Billing 上で表示し、アプリからはリンクで案内してください（後述の「Billing へのリンク」を参照）。Billing のブラウザオリジンでは、`BillingBrowserClient.checkout({price_code,quantity,operation_id},signal?)` が注文 ID とホスト型ページの URL を、`BillingBrowserClient.portal(signal?)` がホスト型ページの URL を返します。利用できるかどうかは環境によって異なります。アプリの計量には、アプリのサービス資格情報とユーザーのアプリ用トークンを使って `meterBalance`、`reserveMeter`、`commitMeter`、`releaseMeter` を呼びます（スコープ `meter:report`）。アプリからの AI 利用では、`listModels(options,capability?)`、`AiClient.generate({input,model_code?,operation_id},options)`（`{request_id,text}` を返す）、`stream(input,options)`（型付きの SSE イベントを返す）がアプリとして認可されるのは、リクエストに `x-aryuki-app-id: <アプリ ID>` ヘッダーが付いていて、アプリに `ai:generate` スコープがある場合だけです。alpha 版の SDK はこのヘッダーを送らないため、ヘッダーを追加する fetch 関数を `HttpTransport` に渡してください。ヘッダーがない場合は Billing アカウントとしての呼び出しとして扱われ、アプリのトークンは拒否されます。
5. ファイルを扱うときは `storagePolicy(appId,options)` を呼び、続けて操作 ID を付けて `reserveAttachment`、`commitAttachment`、`renewAttachment`、`releaseAttachment` を呼びます。操作 ID に使える文字は英数字、`-`、`_` で、最大 96 文字です。本人にストレージ容量（Billing での購入またはギフト）がないと、`reserveAttachment` は `storage_quota_exceeded` を返します。確定と解放は Billing に即時反映され（`storageBreakdown` で確認できます）、管理者向けの使用量の集計は Billing の定期ジョブで更新されるため、数分遅れることがあります。サブアプリの Worker は `createStorageHandler({appId,db,adapter,billing,authenticate})` と自前のバケットを使います。ブラウザでは `TransferClient` を使い、必要に応じて `StorageUploader`、`UploadController`、`@aryuki-dev/storage-vue/style.css` を組み合わせます。
6. 管理者として、同一オリジンから `POST /admin/apps/{id}/integration-check` を実行し、最新のレポートは GET で取得します。Billing の内部バインディングは、`GET /v1/internal/apps/{id}/catalog-status` でレジストリとポリシーの状態を返します。結果が不明または失敗のチェックは、アプリの担当者と確認してください。レポートは参考情報であり、デプロイやアプリの状態は担当者の判断に委ねられます。

HTTP 経由で Auth クライアントを使う場合は `HttpTransport('https://accounts.aryuki.com')` を、Worker のサービスバインディングを使う場合は `ServiceBindingTransport(env.AUTH_SERVICE, 'https://accounts.aryuki.com')` を渡します。どちらも `RequestOptions` を受け取り、アクセストークンとサービストークン、冪等キーと相関 ID、中断シグナルを任意で指定できます。TypeScript の型定義は各パッケージに含まれています。`ApiError` には `status`、`code`、`requestId`、`retryable`、`retryAfter` が含まれます。主なエラーコードは `invalid_client`、`invalid_grant`、`authentication_required`、`STORAGE_QUOTA_EXCEEDED`、`UPLOAD_SESSION_EXPIRED`、`IDEMPOTENCY_CONFLICT`、`BILLING_UNAVAILABLE`、`portal_unavailable` です。401 では再認証し、403 では権限を確認し、409 では競合を解消し、429 と 503 では再試行の指示に従ってください。

## ローカルで連携を試す

上記のコマンドで shared-types、auth-sdk、billing-sdk をインストールします。次のコードを `example.mjs` として保存し、`node example.mjs` を実行してください。サブアプリと同じ手順で認可コードを交換し、本人のストレージ使用量を読み取ります。2 種類のトランスポートの両方で、ヘッダーを検査する代替サーバーに対して実行するため、ネットワークは使いません。

```js
import assert from 'node:assert/strict';
import { HttpTransport, ServiceBindingTransport } from '@aryuki-dev/shared-types';
import { AuthClient } from '@aryuki-dev/auth-sdk';
import { BillingClient } from '@aryuki-dev/billing-sdk';

// A stand-in for Auth Center and Billing: it checks the headers a SubApp must send.
async function fetchFixture(request) {
  const { pathname } = new URL(request.url);
  const service = request.headers.get('x-aryuki-service-authorization');
  if (pathname === '/v2/auth/token' && service === 'Bearer fixture-service') return Response.json({
    access_token: 'fixture-access', refresh_token: 'fixture-refresh',
    token_type: 'Bearer', expires_in: 900,
  });
  if (pathname === '/v1/storage/breakdown' && service === 'Bearer fixture-service'
      && request.headers.get('authorization') === 'Bearer fixture-access') {
    return Response.json({ used_bytes: 1040, reserved_bytes: 0, limit_bytes: 1073741824,
      available_bytes: 1073740784, overage_bytes: 0, overage_with_reservations_bytes: 0 });
  }
  return Response.json({ code: 'not_found' }, { status: 404 });
}
for (const transport of [
  new HttpTransport('https://fixture.example.invalid', fetchFixture),
  new ServiceBindingTransport({ fetch: fetchFixture }),
]) {
  const grant = await new AuthClient(transport, 'demo').exchange(
    { code: 'fixture-code', verifier: 'fixture-verifier', redirectUri: 'https://app.example.invalid/callback' },
    { serviceToken: 'fixture-service' },
  );
  const usage = await new BillingClient(transport).storageBreakdown('demo',
    { serviceToken: 'fixture-service', accessToken: grant.access_token });
  assert.equal(usage.used_bytes, 1040);
}
console.log('Both transports passed');
```

## 更新と公開

アップグレードの前に、互換性のあるパッケージの組み合わせに固定し、保存済みセッション、冪等な操作、HTTP とバインディングによる連携をテストしてください。バージョンは SemVer に従い、公開済みのバージョンは残します。新しいリリースは毎回承認を得てから行います。ビルド、テスト、パッケージ化を行い、アーカイブの中身を確認したうえで、まず shared-types を、次に依存関係の順に利用側のパッケージを公開します。この alpha シリーズでは `npm publish ./artifacts/<tarball>.tgz --registry=https://npm.pkg.github.com --access=restricted --tag=alpha` を使います。公開した各バージョンは、GitHub Packages から別環境にインストールして確認してください。

## Billing へのリンク、コールバック、アプリのバージョン

請求、サブスクリプション、使用量、購入へのリンクには `https://billing.aryuki.com/user` を使います。表示する画面は `?view=usage`、`?view=subscriptions`、`?view=transactions`、`?view=apps`、`?view=storage` で指定できます。どの画面（利用者向けか管理者向けか）を開くかは、Billing が自身の管理者権限に基づいて判断します。公開ホームとストアは `/` と `/store` です。

新しいアプリは V2 として登録してください。アプリ ID は変更できませんが、表示名と完全一致の HTTPS コールバック URL の一覧は編集できます。レガシーアプリは、Billing が移行を確認するまで従来の動作を続けます。先にアプリの SDK 連携を更新してテストしてください。Billing が設定の確認待ちを報告した場合は、設定を修正して同じ移行を再実行します。連携チェックは診断のためのものです。

Auth Center が Billing の AI やストレージの分析を表示するかどうかは、アプリで有効にした機能によって決まります。個人向けの通知の既読状態は両サービスで共有されます。Billing は、Auth Center で現在アクティブなアカウントのプロフィールとアバターを取得します。
