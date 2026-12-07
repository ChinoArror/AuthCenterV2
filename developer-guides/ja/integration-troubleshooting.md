# サブアプリ SSO 連携のトラブルシューティング（Example App の事例）

> 更新日：2026-10-24。この以前のトラブルシューティング記録は更新されています。新しいログイン統合およびJWT有効期限については、[統合サインインとサイレント更新](unified-login-and-silent-renewal.md)を参照してください。

2026-03-04で記録された。Cloudflare Workers + Hono + React SPAサブアプリが`accounts.aryuki.com`に接続する場合。

## 1。SPAのCallbackは404を返す

**症状：** Auth Centerは`/sso-callback?token=...`にリダイレクトしますが、Workerは404を返します。React Routerのパスには物理ファイルが存在せず、Workerは未マッチする非APIルートをアセットハンドラーにフォワードする必要があります。以前のデプロイの`not_found_handling`設定だけでは、そのWorkerルートをカバーできなかった。

```toml
[assets]
directory = "dist"
not_found_handling = "single-page-application"
binding = "ASSETS"
```

```typescript
app.notFound(async (c) => c.env.ASSETS.fetch(c.req.raw));
// Bindings must include: ASSETS: Fetcher
```

APIルートによってCallbackパスが吸収されないことを確認し、Callbackパスへの直接ブラウザ再読み込みをテストしてください。

## 2。JWT署名検証に失敗

**症状：** `/api/sso-callback`は`401 Invalid token signature`を返します。登録されたアプリの**アプリシークレット**はアプリを識別するものであり、**グローバルなAuth Center JWT署名キーではありません**。ローカルのHS256検証にはアプリシークレットを使用しないでください。

```typescript
const verifyRes = await fetch('https://accounts.aryuki.com/api/verify?app_id=edge-pdf', {
  headers: { Authorization: `Bearer ${token}` }
});
if (!verifyRes.ok) throw new Error(`Verification rejected: ${verifyRes.status}`);
```

`exp`およびアプリ権限も確認してください。シークレットはバックエンドに保持してください。

## 3。D1は`incomplete input`を報告する

**症状：** `D1_EXEC_ERROR`でマルチステートメントまたは不正なSQL文字列からテーブルを作成する際。元のアプリでは、`db.exec()`が受け取ったSQLの構成により文が切断されました。スキーマ変更には実際のマイグレーションを使用してください。1つの事前準備文に対しては`db.prepare(...).run()`を呼び出し、SQLが完全であることを確認してください。マルチラインSQL文字列を本来無効とみなす必要はありません：問題はその文字列がどのようにパースされ、送信されたかにあります。

```typescript
await db.prepare(
  'CREATE TABLE IF NOT EXISTS users (' +
  'id INTEGER PRIMARY KEY AUTOINCREMENT, ' +
  'uuid TEXT NOT NULL UNIQUE, ' +
  'name TEXT)'
).run();
```

生産用サブアプリでは、各リクエストごとにテーブルを作成するのではなく、マイグレーションを優先してください。

## 4. 関数呼び出しは opaque 500 に変換されます。

**症状:** クリックバックが一般的な 500 で応答します。これは、ボディ解析、ネットワーク検証、および D1 の書き込みが一つの広範なキャッチブロックで共有されているためです。各段階を別々に処理し、fetch タイムアウトを設定し、非 JSON 検証エラーを確認し、クライアントに役に立つがセンシティブでないエラーを返すようにしてください。トークン、アプリシークレット、またはDB資格情報の原始データを返さないでください。

```typescript
let token: string;
try {
  const body = await c.req.json<{ token: string }>();
  if (!body?.token) throw new Error('missing token');
  token = body.token;
} catch {
  return c.json({ success: false, message: 'Invalid request body' }, 400);
}

let verified;
try {
  verified = await fetch(verifyUrl, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(6000)
  });
} catch {
  return c.json({ success: false, message: 'Verification unavailable' }, 503);
}
if (!verified.ok) return c.json({ success: false, message: 'Verification rejected' }, 403);
```

D1の失敗はサーバー上で別途報告し、診断情報を赤字で削除してください。

## 5. Tailwind v4 ダークモードが機能しない

**症状:** `<html>` が `dark` を受信していますが、`dark:*` スタイルが適用されません。古いカスタムバリエーションは、子要素のみを対象にし、`.dark` 自体には対応していません。代わりに：

```css
@custom-variant dark (&:where(.dark *, .dark));
```

## 推奨されるカスタムバックエンドフロー

1. ブラウザをAuth Centerにリダイレクトし、登録されたアプリIDとカスタムURLを含めてください。
2. サブアプリのカスタムバックエンドで `?token=<jwt>` を受信します。
3. タグをサブアプリバックエンドにPOSTしてください。カスタムURLのフルパスをログに記録しないでください。
4. タイムアウトの確認は早期チェックとしてのみ行い、信頼性のある検証のために `/api/verify?app_id=...` を呼び出してください。
5. 本地ユーザーを検証された `uuid`/`sub` と関連付けてください。ローカル D1 レコードをアップデートまたは作成し、サブアプリセッションを作成してください。
6. JWTの有効期限が切れた場合、Auth Centerにリダイレクトして、その有効Cookieを使って再認証してください。統合ガイドに記載されている通りです。

すべての資産、使用行、監査記録、およびその他の所有関係に対して `uuid`/`sub` を使用してください。`name`、`username`、`fullname`、および `email` は表示用のみであり、削除後再利用可能です。

アナリティクスを追跡する場合は、成功したカスタムバックエンド後、エントリー時のページビュー、エグゼイト時の期間、および製品特定のイベント（`pdf_generate` または `r2_upload`）を含めて `login` を送信してください。適切な場合は、非重要なトラッキングを「fire-and-forget」で処理してください。

**以前の注記：** 原始例アプリ統合では`app_id=edge-pdf`とコールバック`https://pdf.andog.eu/sso-callback`が使用されました。古いソースドキュメントに示されたシークレット値はここでは意図的に省略されています。アクティブなアプリシークレットはWorkerのシークレットのみに保存し、公開ドキュメントに掲載された過去の認証情報をすべて回転してください。

## 管理者役割の互換性

JWTには`email`、`email_verified`、`role`、およびオプションで完全な`avatar_url`が含まれます。legacyサブアプリは`name === "admin"`を管理者として扱うことができますが、すべての新規サブアプリは`role === "admin"`および`role === "user"`を使用する必要があります。登録は、`admin`を含むユーザー名またはフルネームを拒否し、legacyアプリの移行中に混乱を減らすためです。

## V2.4互換性に関する注意

ロールアウト中にまずアプリ、発行者、エンドポイントファミリーおよび環境を特定してください。合成アカウントで再現し、リクエストIDを記録してください。legacyコールバックおよびV2コード交換は異なるワイヤーコントラクトを使用します。
