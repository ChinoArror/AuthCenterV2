# サブアプリでの Agent の利用枠とレート制限の連携

> 更新日: 2026-10-10

このガイドでは、SSO で連携しているサブアプリが Auth Center の Agent 制限を使って、モデル API へのリクエストの頻度とトークンの消費量を制御する方法を説明します。

## 1. 利用枠の仕組み

利用枠の仕組みは基本の SSO とは独立しています。記録と制限の対象になるのは、**Enable Agent Limits** を有効にしたアプリへのリクエストだけです。有効にしたアプリでは、管理者がユーザーに権限を与え、RPM、RPD、1 日あたりのトークン数を設定します。権限の付与と数値の制限は別のものです。アプリの権限がないユーザーは、制限の欄が空でも拒否されます。権限のあるユーザーで欄が空の場合は無制限、`0` はゼロ、それ以外の 0 以上の整数はその値ちょうどが上限になります。

連携は 2 段階です。LLM を呼び出す前にユーザーのアクセス権と残りの利用枠を**事前確認**し、応答を受け取った後に実際に使ったトークン数を**事後報告**します。ストリーミング中の応答を途中で止めないよう、`/api/quota/consume` は使用量を記録するだけです。そのリクエストで上限を超えた場合は、次の事前確認で制限されます。有効にしたアプリの利用状況は、使用量のグラフとトークンのレポートに表示されます。

## 2. 管理画面での設定

管理者として **Applications** を開きます。アプリの作成時に **Enable Agent Limits** を選ぶか、**App Details** を開いて有効にし、保存します。そのアプリの `app_id` と `secret_key` はサブアプリのサーバー側の環境に保存し、フロントエンドのコードには含めないでください。

**Permissions** でユーザーにアプリの権限を与え、その **Settings** から次の項目を設定します。

| 項目 | 単位 | 意味 |
| --- | --- | --- |
| RPM | リクエスト／分 | 1 分あたりのリクエスト数 |
| RPD | リクエスト／日 | 1 日あたりのリクエスト数 |
| Tokens Per Day | トークン数／日 | 1 日あたりの入力と出力の合計トークン数。`100000` は 100,000 トークンという意味で、「100k」のような省略表記ではありません |

どの項目も同じ規則です。空欄は無制限、`0` はゼロ、それ以外の 0 以上の整数はその値ちょうどが上限です。この設定だけではアプリの権限は付与されません。

## 3. モデルを呼び出す前の事前確認

サブアプリのバックエンドで、サインイン中のユーザーの変わらない Auth Center の `uuid`（または JWT の `sub`）、アプリ ID、アプリのシークレットを使います。

```javascript
const AUTH_CENTER_URL = 'https://accounts.aryuki.com';

async function checkQuota(uuid, env) {
  const url = `${AUTH_CENTER_URL}/api/quota/check?uuid=${encodeURIComponent(uuid)}&app_id=${encodeURIComponent(env.YOUR_APP_ID)}`;
  const response = await fetch(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${env.YOUR_SECRET_KEY}` }
  });
  if (!response.ok) {
    if (response.status === 429) throw new Error('Quota exceeded; try later or contact an administrator.');
    if (response.status === 403) throw new Error('This account is not authorized for this app or quota.');
    if (response.status === 401) throw new Error('App secret is invalid.');
    throw new Error(`Quota check failed: HTTP ${response.status}`);
  }
  return response.json(); // { valid: true, quota, remaining_tokens: ... }
}
```

利用枠の対象として表示名やメールアドレスを使わないでください。これらは変更されたり、別のアカウントで再利用されたりすることがあります。

## 4. 実際の消費量を報告する

LLM の応答を受け取ったら、実際に使った合計トークン数を取得して Auth Center に送ります。Cloudflare Worker では、可能な場合は `ctx.waitUntil(...)` を使い、集計のためにユーザーへの応答が遅れないようにしてください。

```javascript
async function consumeQuota(uuid, totalTokens, env) {
  const response = await fetch(`${AUTH_CENTER_URL}/api/quota/consume`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.YOUR_SECRET_KEY}`
    },
    body: JSON.stringify({ uuid, app_id: env.YOUR_APP_ID, tokens: totalTokens })
  });
  if (!response.ok) console.error('Quota accounting failed:', response.status);
}
```

## 5. プロバイダーからトークンの使用量を読み取る

応答の形式は、ストリーミングかどうかやプロバイダーによって異なります。以下は例であり、各プロバイダーの最新の API 仕様の確認に代わるものではありません。

### OpenAI 互換（ストリーミングなし）

```javascript
const totalTokens = data.usage.total_tokens;
```

### OpenAI 形式の SSE ストリーミング

最後のチャンクで使用量を返すよう指定し、その `usage` を読み取ります。

```javascript
const body = {
  model: 'gpt-4o',
  messages: [],
  stream: true,
  stream_options: { include_usage: true }
};
// While decoding SSE chunks:
if (chunk.usage) totalTokens = chunk.usage.total_tokens;
```

最後のチャンクには、生成されたテキストを含まずに使用量だけが入っていることがあります。

### Anthropic Claude

ストリーミングなしの応答では `data.usage.input_tokens + data.usage.output_tokens` を合計します。ストリーミングでは、`message_start` の `input_tokens` を記録し、`message_delta` イベントの `output_tokens` を加算します。

### Google Gemini

ストリーミングなしの出力、またはストリーミングの最後のチャンクで、`data.usageMetadata.totalTokenCount` があればその値を使います。

## V2.4 との互換性について

V2 にまだ切り替えていないアプリには、従来の利用枠と Test Access のレポートが引き続き提供されます。V2 の SDK では、残りの割合、リセット時刻、独立したクレジットを確認できます。従来のテスト呼び出しや 1 日あたりの利用枠を、商品の残高に換算しないでください。
