# Administrator guide

> Updated: 2026-12-10

Aryuki Account administration opens at `accounts.aryuki.com/dash` for administrator accounts. It manages people, sign-in, Apps and security. Prices, purchases, gifts and refunds are managed in [Billing administration](https://billing.aryuki.com/user/docs/en/admin.html).

## Find and manage a person {#users}

1. Open **Users**. Filter by **All**, **Active**, **Paused** or **Email not verified**, or search by name, username or email.
2. Select a person to open their record.
3. **Profile and account** shows their details and lets you pause or delete the account. **Devices and security** shows their sessions, 2-Step Verification and recent security activity.

| Action | Effect |
| --- | --- |
| **Pause account** | The person cannot sign in or use Apps; existing sessions are signed out. **Continue account** reverses it. |
| **Delete account** | Removes the person and their sessions from Aryuki Account. Purchases recorded in Billing are kept. Cannot be undone. |
| **Set a password** | Sets a new password for the person; they are signed out of other devices. |

To delete an account you must **type the person's username** in the confirmation dialog; **Delete account** stays off until it matches exactly. The same applies to deleting a Legacy App (type its App ID) and a test identity (type its name).

> [!WARNING]
> Administrator accounts cannot be deleted from this page.

**Devices and security** lists the person's signed-in devices (with **Sign out**), whether 2-Step Verification is on, their passkeys and recent security activity. Use [Risk and alerts](#risk) to pause sign-in or security changes for someone.

### Create an account for someone {#create-user}

Select **Create user**, enter the full name, username and an initial password, choose how long the person stays signed in, and save. The person signs in with the username and password and can add an email address and passkeys later. Accounts you create count as **Created by an administrator**, which automatic gifts in Billing can target.

## Registration {#registration-codes}

Open **Registration** to see who can sign up and to change the settings you control:

| Setting | Where it is decided |
| --- | --- |
| Registration mode, allowed email domains, per-network limits | The deployment configuration (read-only here) |
| Public sign-up | The **Public sign-up** switch on this page |
| How long new accounts stay signed in (1–7 days, counted from the person's last sign-in or identity check) | **Session length** on this page |
| Google and GitHub sign-ups before a human check | **Abuse protection** on this page |
| What a new account receives | Gifts in Billing: automatic gifts for new accounts, and gift codes people redeem after signing in |

While sign-up is closed, a person can only create an account from an emailed invitation: choose **Invite** next to an available legacy registration code and enter their email. The invitation reserves the code for 7 days. Legacy codes can also be paused, resumed or deleted. New codes are not created here any more; use Registration gifts in Billing.

> [!NOTE]
> New accounts no longer receive App permissions from Aryuki Account. Gifts are set up under **Gifts** in Billing; gift codes are redeemed in Billing after signing in, not entered at sign-up. Legacy App permissions already granted are unchanged.

## Apps {#apps}

### Register an App {#register-app}

Registering creates a **V2 App**: Aryuki Account handles its sign-in, Billing decides who may use it. The form has three steps.

1. Open **Applications** and select **Register an App**.
2. **Configure**
   - **App identity:** **App ID** (permanent; lowercase letters, digits, dots, hyphens) and **Display Name** (shown to people).
   - **Callback URLs:** every exact HTTPS address your App receives sign-in results at, one per line. No wildcards, no `localhost` in production.
   - **Access model:** **Free** (every signed-in person), **Lifetime purchase** (one payment unlocks it; the price comes from Billing), **Subscription** (monthly or yearly plans in Billing) or **Restricted** (only people given access by an administrator or a gift).
   - **Resource meters and storage:** what Billing meters for this App: **AI usage**, **Storage** (files under a Billing storage policy; enter the policy ID, then create the policy in Billing), **Agent runs**, **Compute**, **Items** or a **Custom meter**.
   - **Custom products:** tick if Billing should prepare App-specific products.
   - **Integration:** the **SDK version** the App uses (optional) and its **service credential**: a long random secret unique to this App, kept on the App's backend only.
3. **Pricing:** shows the commercial type and, for a lifetime App, the price Billing will use. Prices are set in Billing.
4. **Review:** check what will be created, then submit.

**Expected result:** the App appears as **Registration pending** until Billing has synchronised it, then as **V2** with **In sync**. If it stays **Waiting to sync**, select **Retry Billing sync**. Next, set its products and prices in Billing (**Commercial setup in Billing**), then let the developer follow the [SubApp integration guide](/dev/docs/en/subapp-integration-v2). **Open integration check** shows whether the registration, callbacks and storage policy are complete.

To change an App later, open it and edit the same sections; each change is recorded under **Registry history**.

### Convert a Legacy App {#convert}

Legacy Apps use per-person permissions in Aryuki Account and receive the older JWT. Select **Convert to V2** on the App to move it to Billing-managed access. **Review impact** shows the legacy permissions, permanent grants, products, orders and storage first; the conversion can't be undone. Existing paid access is preserved; the App ID and people's IDs (UUIDs) stay the same. The App must then use the V2 sign-in described in the [SubApp integration guide](/dev/docs/en/subapp-integration-v2#legacy).

### Legacy App access {#legacy-access}

**Legacy App access** is a grid of people and Legacy Apps. Each cell shows the state: **Enabled**, **Custom limit**, a percentage when near the limit, **Exceeded** or **Closed**. Select a cell to change the role and request limits for that person. Select several people and Apps, then use **Batch enable**, **Batch close** or **Batch quota**. V2 App columns are read-only because Billing decides their access.

### Test access {#test-access}

**Test access** creates temporary test identities so developers can try an App without real accounts. See the [Test identity integration guide](/dev/docs/en/test-identity-integration).

## Security {#security}

### Risk and alerts {#risk}

**Risk and alerts** scores sign-ins and security changes from the last 7 days. Levels are **Low**, **Elevated** and **High**. People see a warning or critical alert without a score.

Open a person to see the events behind the score and to **pause account functions**:

| Pause | Effect |
| --- | --- |
| Security changes paused | The person cannot change sign-in or security settings |
| App sign-in paused | The person cannot sign in to Apps |
| All account functions paused | The person is signed out everywhere and cannot sign in |

Enter a reason. The person is notified, and the action is recorded in their security activity. Choose **Nothing paused** to lift a pause.

**AI review** sends events to an AI model through Billing, which can raise a score but never lower it. Choose **when** (off, Elevated and High events only, or every scored event) and pick the **Billing model alias** from the menu. Aliases that are turned off, or still need shared limits or token prices in Billing → AI models, are listed but can't be chosen. Select **Test AI review** to send a made-up sign-in through the saved alias: it shows the score, or why the review can't run. Only new events are reviewed. If an event's review didn't run, open the person and select **Review again** on that event.

### Your own sign-in {#my-security}

**My sign-in and security** manages your administrator passkeys and 2-Step Verification. Keep at least two ways to sign in.

## Statistics {#statistics}

**Statistics** shows new accounts by sign-up method (daily or monthly, Asia/Hong_Kong time) and, when visitor analytics are set up, page visits and sign-ins over the last 7 days by App, browser and country or region.
