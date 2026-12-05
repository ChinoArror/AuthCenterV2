# サブアプリエージェントのクォータおよびレート制限統合

> 更新日: 2026-10-10

本ガイドは、SSO統合されたサブアプリが、Auth Centerのエージェント制限を活用してモデルAPIのリクエストレートおよびトークン消費を制御する方法を説明します。

## 1. クォータの仕組み

クォータエンジンは基本的なSSOとは別に存在し、**エージェント制限を有効化**されたアプリに対してのみトラフィックを記録および制限します。有効化されたアプリでは、管理者がユーザーを認証し、RPM、RPD、および日間トークンを設定します。認証は数値制限とは別に実行され、アプリへの権限がないユーザーは、制限項目が空であっても認証されません。認証されたユーザーの制限項目が空であれば無制限とみなされ、`0`はゼロを意味し、他の非負整数はその正確な制限値を示します。

統合には2つのステップがあります。**事前チェック**：LLM呼び出し前にユーザーのアクセス権および残余クォータを確認し、**後消費チェック**：レスポンス後に実際のトークン使用量を記録します。ストリーミングレスポンスを破壊しないよう、`/api/quota/consume`は使用量のみを記録します。そのリクエスト中に制限を超過した場合、次回の事前チェックで制限を適用します。有効化されたアプリの活動は使用量チャートおよびトークンレポートに表示されます。

## 2. ダッシュボード設定

管理者として、**アプリケーション**へ移動し、アプリ作成時に**エージェント制限を有効化**するか、**アプリ詳細**を開き、有効化し、保存します。そのアプリの`app_id`と`secret_key`をサブアプリのサーバーサイド環境に配置し、フロントエンドコードには入れない。

**権限**でユーザーをアプリに認証し、その後、そのアプリの**設定**コントロールを使用して：

| フィールド | 単位 | 意味 |
| --- | --- | --- |
| RPM | リクエスト/分 | 分単位のリクエストレート |
| RPD | 日ごとのリクエスト数 | 日ごとのリクエスト数 |
| 日ごとのトークン数 | 日ごとの原始トークン数 | 日間入出力トークン許可量；`100000`は100,000トークンを意味し、100kという略語ではない |

各フィールドは同じルールを使用：空白＝無制限、`0`＝許可量ゼロ、非負の整数＝その正確な許可量。これはアプリの権限付与自体ではない。

## 3。モデル呼び出し前に事前チェック

サブアプリバックエンドでは、サインインユーザーの安定したAuth Center`uuid`（またはJWT `sub`）、アプリID、アプリシークレットを使用：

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

ディスプレイ名またはメールアドレスを許可対象として使用しない。これらは変更可能であり、他のアカウントで再利用される可能性がある。

## 4。実際の消費量を報告

LLMが応答した後、その実際のトークン使用量を取得し、Auth Centerに送信。可能な限り、クラウドflare Worker内で`ctx.waitUntil(...)`を使用して、会計処理がユーザーへの応答を遅らすことを防ぐ。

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

## 5。プロバイダーからトークン使用量を読み取る

ストリーミングと非ストリーミング呼び出しのプロバイダー応答形式は異なる。これらは例であり、プロバイダーの現在のAPI契約を確認するための代替ではない。

### OpenAI互換、非ストリーミング

```javascript
const totalTokens = data.usage.total_tokens;
```

### OpenAIスタイルのSSEストリーミング

最終ストリーミングチャンクに使用量を含むリクエストを読み取り、その`usage`フィールドを取得：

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

最終ブロックは生成されたテキストのdeltaなしで使用可能である。

### Anthropic Claude

ネストレスレスレスponseの場合、`data.usage.input_tokens + data.usage.output_tokens`を追加してください。ストリーミングの場合、`message_start`から`input_tokens`をキャプチャし、`message_delta`から`output_tokens`を累積してください。

### Google Gemini

ネストレスレスレスponseまたは最終ストリーミングブロックの場合、`data.usageMetadata.totalTokenCount`を提供された場合に使用してください。

## V2.4互換性に関する注意

旧版クォータおよびテストアクセスレポートは、未切断アプリに対して継続して提供されています。V2 SDKの使用は残りのパーセンテージ、リセット時間、独立したクレジットを暴露します。旧版テスト呼び出しまたは日次クォータを製品残高に変換しないでください。
