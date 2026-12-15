# 管理者ガイド

> 更新日: 2026-12-10

Aryuki Account の管理画面は、管理者アカウントで `accounts.aryuki.com/dash` から開きます。ユーザー、サインイン、App、セキュリティを管理します。価格、購入、ギフト、返金は [Billing の管理画面](https://billing.aryuki.com/user/docs/ja/admin.html)で管理します。

## ユーザーを探して管理する {#users}

1. **Users** を開きます。**All**、**Active**、**Paused**、**Email not verified** で絞り込むか、名前、ユーザー名、メールアドレスで検索します。
2. 人を選ぶと記録が開きます。
3. **Profile and account** では詳細を確認し、アカウントを一時停止または削除できます。**Devices and security** では、セッション、2 段階認証、最近のセキュリティアクティビティを確認できます。

| 操作 | 結果 |
| --- | --- |
| **Pause account** | サインインと App の利用ができなくなり、既存のセッションはサインアウトされます。**Continue account** で元に戻せます。 |
| **Delete account** | Aryuki Account からその人とセッションを削除します。Billing に記録された購入は残ります。元に戻せません。 |
| **Set a password** | その人の新しいパスワードを設定します。他の端末からはサインアウトされます。 |

アカウントを削除するには、確認ダイアログで **その人のユーザー名を入力** する必要があります。完全に一致するまで **Delete account** は押せません。Legacy App の削除（App ID を入力）とテスト ID の削除（名前を入力）も同様です。

> [!WARNING]
> 管理者アカウントはこのページから削除できません。

**Devices and security** には、その人のサインイン中の端末（**Sign out** 付き）、2 段階認証の状態、パスキー、最近のセキュリティ操作が表示されます。サインインやセキュリティ変更を一時停止するには [リスクとアラート](#risk) を使います。

### 代わりにアカウントを作成する {#create-user}

**Create user** を選び、氏名、ユーザー名、初期パスワード、サインイン状態を保つ日数を入力して保存します。その人はユーザー名とパスワードでサインインし、後からメールアドレスやパスキーを追加できます。作成したアカウントは **管理者による作成** として扱われ、Billing の自動ギフトの対象に指定できます。

## 登録 {#registration-codes}

**Registration** では、誰が登録できるかを確認し、管理者が変更できる設定を編集します。

| 設定 | 決める場所 |
| --- | --- |
| 登録モード、許可するメールドメイン、ネットワークごとの上限 | デプロイの設定（ここでは読み取り専用） |
| 一般の登録 | このページの **Public sign-up** スイッチ |
| 新しいアカウントのサインイン維持期間（1〜7 日。最後のサインインまたは本人確認から数えます） | このページの **Session length** |
| 人間確認を求めるまでの Google・GitHub 登録数 | このページの **Abuse protection** |
| 新しいアカウントが受け取るもの | Billing のギフト（新規アカウント向けの自動ギフトと、サインイン後に利用するギフトコード） |

登録が停止されている間は、メールで招待された人だけがアカウントを作成できます。利用可能な旧登録コードの横の **Invite** を選び、相手のメールアドレスを入力します。招待するとコードは 7 日間予約されます。旧コードは一時停止、再開、削除もできます。新しいコードはここでは作成できなくなったため、Billing の Registration gifts を使ってください。

> [!NOTE]
> 新しいアカウントに Aryuki Account から App の権限が付与されることはなくなりました。ギフトは Billing の **Gifts** で設定します。ギフトコードは登録時ではなく、サインイン後に Billing で利用します。付与済みの Legacy App の権限は変わりません。

## App {#apps}

### App を登録する {#register-app}

登録すると **V2 App** が作成されます。サインインは Aryuki Account が、利用できる人は Billing が決めます。フォームは 3 つのステップです。

1. **Applications** を開き、**Register an App** を選びます。
2. **Configure**
   - **App identity:** **App ID**（変更不可。英小文字、数字、ドット、ハイフン）と **Display Name**（利用者に表示）。
   - **Callback URLs:** App がサインイン結果を受け取る完全一致の HTTPS アドレスを 1 行に 1 つ。ワイルドカード不可、本番では `localhost` 不可。
   - **Access model:** **Free**（サインインした全員）、**Lifetime purchase**（1 回の支払いで利用可能。価格は Billing が決めます）、**Subscription**（Billing の月額・年額プラン）、**Restricted**（管理者やギフトで利用を与えられた人だけ）。
   - **Resource meters and storage:** Billing がこの App で計測するもの: **AI usage**、**Storage**（Billing のストレージポリシーに基づくファイル。ポリシー ID を入力し、Billing でポリシーを作成します）、**Agent runs**、**Compute**、**Items**、**Custom meter**。
   - **Custom products:** Billing に App 固有の商品を用意させる場合にオンにします。
   - **Integration:** App が使う **SDK バージョン**（任意）と **サービス認証情報**（この App 専用の長いランダムな秘密。App のバックエンドだけに保管）。
3. **Pricing:** 商用の種類と、買い切り App の場合は Billing が使う価格が表示されます。価格は Billing で設定します。
4. **Review:** 作成される内容を確認して送信します。

**結果:** Billing との同期が終わるまで **Registration pending** と表示され、その後 **V2**・**In sync** になります。**Waiting to sync** のままなら **Retry Billing sync** を選びます。次に Billing で商品と価格を設定し（**Commercial setup in Billing**）、開発者に [SubApp 連携ガイド](/dev/docs/ja/subapp-integration-v2) に沿って実装してもらいます。**Open integration check** で登録、コールバック、ストレージポリシーがそろっているか確認できます。

後から App を変更するときは、App を開いて同じ項目を編集します。変更は **Registry history** に記録されます。

### Legacy App を変換する {#convert}

Legacy App は Aryuki Account で 1 人ずつ権限を管理し、旧形式の JWT を受け取ります。App の **Convert to V2** を選ぶと、Billing が管理するアクセスに移行します。先に **Review impact** で旧権限、永続付与、商品、注文、ストレージが表示されます。変換は元に戻せません。既存の有料アクセスは維持され、App ID と各ユーザーの ID（UUID）は変わりません。その後、App は [SubApp 連携ガイド](/dev/docs/ja/subapp-integration-v2#legacy) の V2 サインインを使う必要があります。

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

**AI review** は、Billing を通じてイベントを AI モデルに送ります。AI はスコアを上げることはできますが、下げることはありません。**いつ使うか**（オフ、Elevated と High のイベントのみ、またはスコア化されたすべてのイベント）を選び、メニューから **Billing model alias** を選びます。オフになっているエイリアスや、Billing → AI models で共有上限やトークン価格がまだ必要なエイリアスは、一覧に表示されますが選べません。**Test AI review** を選ぶと、保存したエイリアスで架空のサインインを送り、スコア、またはレビューを実行できない理由を表示します。レビューされるのは新しいイベントだけです。レビューが実行されなかったイベントは、その人を開いて **Review again** を選びます。

### 自分のサインイン {#my-security}

**My sign-in and security** では、管理者自身のパスキーと 2 段階認証を管理します。サインイン方法は 2 つ以上用意してください。

## 統計 {#statistics}

**Statistics** には、登録方法ごとの新規アカウント数（日別または月別、Asia/Hong_Kong 時間）と、訪問者分析が設定されている場合は過去 7 日間のページ訪問とサインインが App、ブラウザー、国・地域別に表示されます。
