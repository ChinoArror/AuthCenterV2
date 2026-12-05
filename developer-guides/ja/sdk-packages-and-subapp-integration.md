# SDKパッケージおよびSubApp統合

## アプリバージョンと変換

新規アプリを**V2アプリを登録**して、正確なHTTPSカバースを設定し、商業モデル、リソースメーター、カスタム製品要件、ストレージ用の請求ポリシーを構成してください。アプリ固有の認証情報をWorker Secretsに保持してください。Authorization Code with PKCE S256およびapp:sessionスコープを使用してください。ストレージメータリングには、検証済みサービスIDおよびstorage:meterスコープが必要です。

既存アプリは管理者が変換するまでLegacyとして残ります。SubApp SDK、カバース、サーバー側のリフレッシュ、請求統合を適応し、**V2への変換**を開始してください。アドバイスのアプリ統合チェックおよび変換プレビューをレビューしてください。請求確認が待機している間は、Legacyアクセスとカウンターが依然として权威を有します。依存関係を修正し、元のコマンドを再実行してください。確認後、アプリはV2に変更されます。設定更新およびV2-compatibleコードのロールバックは依然として利用可能です。

アプリID、ユーザーUUID、歴史的権限、検証済み永続権利は変換後も保持されます。歴史的権限のみでは有料権利は成立しません。請求はV2商業アクセスを許可し、使用量をメーター化します。各アプリのカットオーバー時に、通常ログイン、祖父アクセス、セッションの削除、バックグラウンドの再新を確認してください。

7つのパッケージはプライベート`aryuki-dev` GitHub Packagesリジストリ、`https://npm.pkg.github.com`を使用します。Auth、Billing、Storageを`0.1.0-alpha.2`に固定し、他の4つのパッケージを`0.1.0-alpha.1`に固定してください。

| パッケージ | 使用 | Aryuki依存関係 |
| --- | --- | --- |
| [@aryuki-dev/shared-types](https://github.com/orgs/aryuki-dev/packages/npm/package/shared-types) | 両方のトランスポート、セッションおよびストレージ型のHTTPエラー | なし |
| [@aryuki-dev/auth-sdk](https://github.com/orgs/aryuki-dev/packages/npm/package/auth-sdk) | PKCE、グラント交換、リフレッシュ、キャンセル、テストアクセス | shared-types |
| [@aryuki-dev/billing-sdk](https://github.com/orgs/aryuki-dev/packages/npm/package/billing-sdk) | 使用量、権限、ストレージメトリクス、チェックアウトおよびポータル | shared-types |
| [@aryuki-dev/ai-sdk](https://github.com/orgs/aryuki-dev/packages/npm/package/ai-sdk) | ナンストリーム生成およびSSE | shared-types |
| [@aryuki-dev/storage-sdk](https://github.com/orgs/aryuki-dev/packages/npm/package/storage-sdk) | SubAppファイルセッション、R2バインディングおよびS3アダプター | shared-types、billing-sdk |
| [@aryuki-dev/transfer-client](https://github.com/orgs/aryuki-dev/packages/npm/package/transfer-client) | ブラウザトランスポートキュー、マルチパート進行状況および再開 | shared-types |
| [@aryuki-dev/storage-vue](https://github.com/orgs/aryuki-dev/packages/npm/package/storage-vue) | Vueのアップロードキューとスタイル | Vue 3.5 パートナー |

## インストール

アプリの削除はスコープ app を使用します。Checkout および Portal は BillingBrowserClient を使用し、ブラウザオリジンから提供します。サーバー側のストレージには、アタッチメントライフサイクルメソッドを使用してください。

プロジェクト `.npmrc` にパッケージスコープを追加し、`read:packages` およびパッケージアクセス権限を持つクラシック GitHub PAT で認証してください。必要に応じて、組織 SSO でトークンを承認してください。

```ini
@aryuki-dev:registry=https://npm.pkg.github.com
```

PowerShell:

```powershell
npm.cmd login --scope=@aryuki-dev --auth-type=legacy --registry=https://npm.pkg.github.com
npm.cmd install --save-exact @aryuki-dev/shared-types@0.1.0-alpha.1 @aryuki-dev/auth-sdk@0.1.0-alpha.2 @aryuki-dev/billing-sdk@0.1.0-alpha.2
```

Git Bash:

```bash
npm login --scope=@aryuki-dev --auth-type=legacy --registry=https://npm.pkg.github.com
npm install --save-exact @aryuki-dev/shared-types@0.1.0-alpha.1 @aryuki-dev/auth-sdk@0.1.0-alpha.2 @aryuki-dev/billing-sdk@0.1.0-alpha.2
```

Cloudflare Workers ビルドの場合、ビルドシークレット `GITHUB_PACKAGES_TOKEN` を値 `<READ_PACKAGES_PAT>` で追加し、ロックファイルと変数参照 `.npmrc` をコミットしてください。

```ini
@aryuki-dev:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${GITHUB_PACKAGES_TOKEN}
```

## サブアプリを接続

1. アプリID、正確なHTTPSカバーブック、およびオーディエンスを登録し、サブアプリワーカーに独立したサービス資格情報をプロビジョニングしてください。
2. PKCE S256 を使用して `AuthClient.authorizeUrl(origin,{redirectUri,state,challenge})` を使用し、`exchange({code,verifier,redirectUri},options)` を呼び出す前にステートを検証してください。BFF は返された `SessionGrant` をサーバー側で保存し、セキュアかつ HttpOnly のホスト限定クッキーを設定します。
3. 同一リクエストID を使用して `refresh(refreshToken,requestId,options)` で並列リトライを行い、`revoke({scope},options)` でログアウトします。`verifyUserToken(options,scope?)` および `getAppConfig(options)` を読み取り、スコープおよびオーディエンスの証拠を確認します。CLI テストアクセスは `exchangeTestAccess({name,secret,targetSubapp?},options)` を使用し、legacy クライアントは `verifyLegacy(token,options)` を呼び出します。
4. Billing にサービス資格情報と一致するユーザーアクセストークンを渡します。`usage(options)` は `UsageSummary` を返します。`entitlements(options)` および `listModels(options,capability?)` は `{items}` を返します。Billing ブラウザオリジンでは、`BillingBrowserClient.checkout({price_code,quantity,operation_id},signal?)` は注文IDおよびホストURLを返します。`BillingBrowserClient.portal(signal?)` はホストURLを返します。利用可能性は環境によって異なります。`AiClient.generate({input,model_code?,operation_id},options)` は `{request_id,text}` を返します。`stream(input,options)` は型付きSSEイベントを生成します。
5. ファイルに対しては、`storagePolicy(appId,options)`を呼び出し、その後`reserveAttachment`、`commitAttachment`、`renewAttachment`、または`releaseAttachment`を操作IDと共に呼び出します。SubApp Workerは`createStorageHandler({appId,db,adapter,billing,authenticate})`と自身のバケットを使用します。ブラウザは`TransferClient`を呼び出し、必要に応じて`StorageUploader`を追加し、`UploadController`および`@aryuki-dev/storage-vue/style.css`と共に使用できます。
6. 管理者として、同じオリジンの`POST /admin/apps/{id}/integration-check`を実行し、その後GETメソッドで最後のレポートを読み取ります。Billing内部バインディングは`GET /v1/internal/apps/{id}/catalog-status`でレジストリおよびポリシー証拠を提供します。不明または失敗したチェックはアプリオーナーに確認してください。レポートはアドバイスであり、展開およびアプリ状態はオーナーの制御下にあります。

HTTP認証クライアントとして`HttpTransport('https://accounts.aryuki.com')`を使用するか、Workerバインディングを`ServiceBindingTransport(env.AUTH_SERVICE, 'https://accounts.aryuki.com')`として渡します。両方とも`RequestOptions`を受け取り、オプションでアクセストークンおよびサービストークン、一意性IDおよび相関ID、および中止シグナルを含みます。TypeScriptの署名は各パッケージに同梱されています。`ApiError`は`status`、`code`、`requestId`、`retryable`、および`retryAfter`を含みます。共通コードには`invalid_client`、`invalid_grant`、`authentication_required`、`STORAGE_QUOTA_EXCEEDED`、`UPLOAD_SESSION_EXPIRED`、`IDEMPOTENCY_CONFLICT`、`BILLING_UNAVAILABLE`、および`portal_unavailable`が含まれます。401で再認証を行い、403で認可を確認し、409でコンフリクトを調整し、429および503でリトライ詳細を尊重します。

## ローカル統合を実行する

上記のコマンドから shared-types、auth-sdk および billing-sdk をインストールしてください。以下の内容を `example.mjs` として保存し、`node example.mjs` を実行してください。両方のトランスポートは合成データに基づいて動作します。

```js
import assert from 'node:assert/strict';
import { HttpTransport, ServiceBindingTransport } from '@aryuki-dev/shared-types';
import { AuthClient } from '@aryuki-dev/auth-sdk';
import { BillingClient } from '@aryuki-dev/billing-sdk';

async function fetchFixture(request) {
  const { pathname } = new URL(request.url);
  if (pathname === '/v2/auth/token') return Response.json({
    access_token: 'fixture-access', refresh_token: 'fixture-refresh',
    token_type: 'Bearer', expires_in: 900,
  });
  if (pathname === '/v1/me/entitlements' && request.headers.get('authorization') === 'Bearer fixture-access') {
    return Response.json({ items: [{ app_id: 'demo', access: true }] });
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
  const { items } = await new BillingClient(transport).entitlements({ accessToken: grant.access_token });
  assert.equal(items[0].access, true);
}
console.log('Both transports passed');
```

## 更新および公開

関連パッケージセットをインストールし、保持されたセッション、恒等性保証操作、HTTPおよびバインディング統合をテストする。SemVerを用いて、既存の公開バージョンを維持する。各新バージョンのリリースには承認を得る。ビルド、テスト、アーカイブ作成、検証を行い、まず共有型を、その後依存関係順にそのコンシューマーを公開する。このアルファシリーズでは`npm publish ./artifacts/<tarball>.tgz --registry=https://npm.pkg.github.com --access=restricted --tag=alpha`を使用する。GitHub Packagesから独立したインストールで各バージョンを検証する。
## バillingリンク、カババックおよびアプリバージョン

バilling、サブスクリプション、使用量および購入リンクには `https://billing.aryuki.com/user` を使用してください。named workspace ターゲットには `?view=usage`、`?view=subscriptions`、`?view=transactions`、`?view=apps` および `?view=storage` が含まれます。バilling は自身の管理者権限に基づいてワークスペースを解決します。その公開ホームおよびストアは `/` および `/store` です。

新規アプリを V2 として登録してください。アプリIDは固定されますが、表示名および正確なHTTPSカババックリストは編集可能です。legacy Apps は、Billing による明示的な変換認可が行われる前に既存の動作を維持します。アプリのSDK統合をまず更新およびテストしてください。Billing が待機中の設定を報告した場合、それを修正し、同じ変換を再試行してください。統合チェックは診断的です。

アプリの機能を有効にすることで、AuthCenterがBilling AIおよびストレージ分析を表示するかどうかが決定されます。個人通知は、両サービス間で読み取り状態を共有します。Billingは、アクティブなAuthCenter識別情報に基づいてプロフィールおよびアイコン情報を取得します。
