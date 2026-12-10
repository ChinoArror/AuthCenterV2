# サブアプリの SSO 連携のトラブルシューティング（Example App の事例）

> **Legacy（旧バージョン）。** このガイドは Legacy App 向けです。新しい App は V2 を使います。[SubApp 連携の全手順](subapp-integration-v2.md)を参照してください。

> 更新日: 2026-10-24。過去のトラブルシューティングの記録で、順次更新中です。新しいサインイン連携と JWT の有効期限への対応は、[統合サインインとサイレント更新](unified-login-and-silent-renewal.md)に従ってください。

2026-03-04 に、Cloudflare Workers + Hono + React SPA のサブアプリを `accounts.aryuki.com` に接続した際の記録です。

## 1. SPA のコールバックが 404 を返す

**症状:** Auth Center が `/sso-callback?token=...` にリダイレクトするが、Worker が 404 を返す。React Router のパスには実ファイルがないため、Worker は API 以外の一致しないルートをアセットのハンドラーに渡す必要があります。当時のデプロイでは、`not_found_handling` の設定だけでは Worker のルートをカバーできませんでした。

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

コールバックのパスが API のルートに吸収されていないことを確認し、コールバックのページをブラウザで直接再読み込みしてテストしてください。

## 2. JWT の署名の検証に失敗する

**症状:** `/api/sso-callback` が `401 Invalid token signature` を返す。登録したアプリの **App Secret** はアプリを識別するためのもので、Auth Center 全体の JWT 署名鍵では**ありません**。App Secret を使ってローカルで HS256 の検証をしないでください。

```typescript
const verifyRes = await fetch('https://accounts.aryuki.com/api/verify?app_id=edge-pdf', {
  headers: { Authorization: `Bearer ${token}` }
});
if (!verifyRes.ok) throw new Error(`Verification rejected: ${verifyRes.status}`);
```

`exp` とアプリの権限も確認してください。シークレットはバックエンドにのみ置きます。

## 3. D1 が `incomplete input` を報告する

**症状:** 複数の文を含む、または不正な SQL 文字列でテーブルを作成しようとして `D1_EXEC_ERROR` になる。元のアプリでは、`db.exec()` への SQL の渡し方が原因で文が途中で切れていました。スキーマの変更には正式なマイグレーションを使い、1 つの文を実行するときは `db.prepare(...).run()` を使って SQL が完全か確認してください。複数行の SQL 文字列そのものが不正なのではなく、解析と送信の仕方が問題でした。

```typescript
await db.prepare(
  'CREATE TABLE IF NOT EXISTS users (' +
  'id INTEGER PRIMARY KEY AUTOINCREMENT, ' +
  'uuid TEXT NOT NULL UNIQUE, ' +
  'name TEXT)'
).run();
```

本番のサブアプリでは、リクエストのたびにテーブルを作成するのではなく、マイグレーションを使ってください。

## 4. 検証の呼び出しが原因不明の 500 になる

**症状:** 本文の解析、ネットワーク越しの検証、D1 への書き込みを 1 つの大きな catch でまとめて処理しているため、コールバックが一般的な 500 を返す。段階ごとに処理を分け、fetch にはタイムアウトを設定し、JSON でない検証エラーの中身を確認し、クライアントには役に立つが機密を含まないエラーを返してください。トークン、アプリのシークレット、データベースの資格情報をそのまま返してはいけません。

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

D1 の失敗は、機密情報を伏せた診断情報とともにサーバー側で別に記録してください。

## 5. Tailwind v4 のダークモードが効かない

**症状:** `<html>` に `dark` クラスが付いているのに `dark:*` のスタイルが適用されない。以前のカスタムバリアントは子孫要素にしか一致せず、`.dark` が付いた要素自身に一致していませんでした。次のように指定します。

```css
@custom-variant dark (&:where(.dark *, .dark));
```

## 推奨するコールバックの流れ

1. 登録済みのアプリ ID とコールバック URL を付けて、ブラウザを Auth Center にリダイレクトします。
2. サブアプリのコールバックで `?token=<jwt>` を受け取ります。
3. トークンをサブアプリのバックエンドに POST します。コールバックの URL 全体をログに記録しないでください。
4. 有効期限のデコードは事前の確認としてのみ使い、正式な検証には `/api/verify?app_id=...` を呼びます。
5. ローカルのユーザーを検証済みの `uuid`／`sub` に結び付け、D1 のレコードを作成または更新して、サブアプリのセッションを作成します。
6. JWT の有効期限が切れたら、統合ガイドの説明どおり Auth Center にリダイレクトし、有効な Cookie で更新します。

資産、使用量の記録、監査ログなど、所有者を表すすべての関係には `uuid`／`sub` を使ってください。`name`、`username`、`fullname`、`email` は表示用で、アカウントの削除後に再利用されることがあります。

分析を記録する場合は、コールバックが成功した後に `login` を、ページを開いたときにページビューを、離れるときに滞在時間を、さらに `pdf_generate` や `r2_upload` のような製品固有のイベントを送信します。重要でない記録は、可能な場合は結果を待たずに送信してください。

**過去の記録について:** 当時の Example App の連携では `app_id=edge-pdf` とコールバック `https://pdf.andog.eu/sso-callback` を使っていました。元の文書に記載されていたシークレットの値は、意図的に省略しています。現在使っているアプリのシークレットは Worker のシークレットにのみ保存し、公開文書に掲載されたことのある資格情報はすべて再発行してください。

## 管理者ロールの互換性

JWT には `email`、`email_verified`、`role`、任意で完全な URL の `avatar_url` が含まれます。従来のサブアプリには `name === "admin"` を管理者として扱うものがありますが、新しいサブアプリはすべて `role === "admin"` と `role === "user"` を使ってください。従来のアプリの移行中の混乱を避けるため、大文字・小文字を問わず `admin` を含むユーザー名や氏名での登録は拒否されます。

## V2.4 との互換性について

移行の作業中は、まずアプリ、発行者、エンドポイントの系統、環境を特定してください。合成アカウントで再現し、リクエスト ID を記録します。従来のコールバックと V2 の認可コード交換では、通信の取り決めが異なります。
