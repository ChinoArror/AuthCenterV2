# 管理者ガイド

> 更新日: 2026-12-07

Aryuki Account の管理画面は、管理者アカウントで `accounts.aryuki.com/dash` から開きます。ユーザー、サインイン、App、セキュリティを管理します。価格、購入、ギフト、返金は [Billing の管理画面](https://billing.aryuki.com/user/docs/ja/admin.html)で管理します。

## ユーザーを探して管理する {#users}

1. **Users** を開きます。**All**、**Active**、**Paused**、**Email not verified** で絞り込むか、名前、ユーザー名、メールアドレスで検索します。
2. 人を選ぶと記録が開きます。
3. **Profile and account** では詳細を確認し、アカウントを一時停止または削除できます。**Devices and security** では、セッション、2 段階認証、最近のセキュリティアクティビティを確認できます。

| 操作 | 結果 |
| --- | --- |
| **Pause account** | サインインと App の利用ができなくなり、既存のセッションはサインアウトされます。**Continue account** で元に戻せます。 |
| **Delete account** | Aryuki Account からその人とセッションを削除します。Billing に記録された購入は残ります。元に戻せません。 |

> [!WARNING]
> 管理者アカウントはこのページから削除できません。

### 代わりにアカウントを作成する {#create-user}

**Create user** を選び、氏名、ユーザー名、初期パスワード、サインイン状態を保つ日数を入力して保存します。その人はユーザー名とパスワードでサインインし、後からメールアドレスやパスキーを追加できます。

## 登録 {#registration-codes}

**Registration** では、誰が登録できるかを確認し、管理者が変更できる設定を編集します。

| 設定 | 決める場所 |
| --- | --- |
| 登録モード、許可するメールドメイン、ネットワークごとの上限 | デプロイの設定（ここでは読み取り専用） |
| 一般の登録 | このページの **Public sign-up** スイッチ |
| 新しいアカウントのサインイン維持期間 | このページの **Session length** |
| 人間確認を求めるまでの Google・GitHub 登録数 | このページの **Abuse protection** |
| 新しいアカウントが受け取るもの | Billing のギフト（新規アカウント向けの自動ギフトと、サインイン後に利用するギフトコード） |

登録が停止されている間は、メールで招待された人だけがアカウントを作成できます。利用可能な旧登録コードの横の **Invite** を選び、相手のメールアドレスを入力します。招待するとコードは 7 日間予約されます。旧コードは一時停止、再開、削除もできます。新しいコードはここでは作成できなくなったため、Billing の Registration gifts を使ってください。

> [!NOTE]
> 新しいアカウントに Aryuki Account から App の権限が付与されることはなくなりました。ギフトは Billing の **Gifts** で設定します。ギフトコードは登録時ではなく、サインイン後に Billing で利用します。付与済みの Legacy App の権限は変わりません。

## App {#apps}

### App を登録する {#register-app}

1. **Applications** を開き、**Register an App** を選びます。
2. 3 つのステップに沿って入力します：**Configure**（App 名、App ID、完全一致の HTTPS コールバック URL）、**Pricing**（商用モデル）、**Review**。
3. 送信します。Billing との同期が終わるまで **Registration pending** と表示され、その後 **V2** になります。

新しい App の価格と商品は Billing で設定します（**Commercial setup in Billing**）。

### Legacy App を変換する {#convert}

Legacy App は Aryuki Account で 1 人ずつ権限を管理します。App の **Convert to V2** を選ぶと、Billing が管理するアクセスに移行します。変換中も既存の権限は尊重され、App ID と各ユーザーの ID は変わりません。

### Legacy App のアクセス {#legacy-access}

**Legacy App access** は、ユーザーと Legacy App の表です。各セルには状態が表示されます：**Enabled**、**Custom limit**、上限に近いときの割合、**Exceeded**、**Closed**。セルを選ぶと、その人のロールとリクエスト上限を変更できます。複数の人と App を選び、**Batch enable**、**Batch close**、**Batch quota** でまとめて変更できます。V2 App の列は Billing がアクセスを決めるため、読み取り専用です。

### テストアクセス {#test-access}

**Test access** では、実際のアカウントを使わずに開発者が App を試せる一時的なテスト ID を作成します。[テスト ID 連携ガイド](/dev/docs/ja/test-identity-integration)を参照してください。

## セキュリティ {#security}

### リスクとアラート {#risk}

**Risk and alerts** は、過去 7 日間のサインインとセキュリティの変更をスコア化します。レベルは **Low**、**Elevated**、**High** です。本人にはスコアではなく、警告または重大なアラートが表示されます。

人を開くと、スコアの根拠となったイベントを確認し、**アカウント機能を一時停止** できます。

| 一時停止 | 結果 |
| --- | --- |
| Security changes paused | サインインやセキュリティの設定を変更できません |
| App sign-in paused | App にサインインできません |
| All account functions paused | すべての場所でサインアウトされ、サインインできません |

理由を入力します。本人に通知され、セキュリティアクティビティに記録されます。解除するには **Nothing paused** を選びます。

### 自分のサインイン {#my-security}

**My sign-in and security** では、管理者自身のパスキーと 2 段階認証を管理します。サインイン方法は 2 つ以上用意してください。

## 統計 {#statistics}

**Statistics** には、登録方法ごとの新規アカウント数（日別または月別、Asia/Hong_Kong 時間）と、訪問者分析が設定されている場合は過去 7 日間のページ訪問とサインインが App、ブラウザー、国・地域別に表示されます。
