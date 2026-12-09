# Administrator guide

> Updated: 2026-12-07

Aryuki Account administration opens at `accounts.aryuki.com/dash` for administrator accounts. It manages people, sign-in, Apps and security. Prices, purchases, gifts and refunds are managed in [Billing administration](https://billing.aryuki.com/user/docs/en/admin.html).

## Find and manage a person {#users}

1. Open **Users**. Filter by **All**, **Active**, **Paused** or **Email not verified**, or search by name, username or email.
2. Select a person to open their record.
3. **Profile and account** shows their details and lets you pause or delete the account. **Devices and security** shows their sessions, 2-Step Verification and recent security activity.

| Action | Effect |
| --- | --- |
| **Pause account** | The person cannot sign in or use Apps; existing sessions are signed out. **Continue account** reverses it. |
| **Delete account** | Removes the person and their sessions from Aryuki Account. Purchases recorded in Billing are kept. Cannot be undone. |

> [!WARNING]
> Administrator accounts cannot be deleted from this page.

### Create an account for someone {#create-user}

Select **Create user**, enter the full name, username and an initial password, choose how long the person stays signed in, and save. The person signs in with the username and password and can add an email address and passkeys later.

## Registration {#registration-codes}

Open **Registration** to see who can sign up and to change the settings you control:

| Setting | Where it is decided |
| --- | --- |
| Registration mode, allowed email domains, per-network limits | The deployment configuration (read-only here) |
| Public sign-up | The **Public sign-up** switch on this page |
| How long new accounts stay signed in | **Session length** on this page |
| Google and GitHub sign-ups before a human check | **Abuse protection** on this page |
| What a new account receives | Gifts in Billing: automatic gifts for new accounts, and gift codes people redeem after signing in |

While sign-up is closed, a person can only create an account from an emailed invitation: choose **Invite** next to an available legacy registration code and enter their email. The invitation reserves the code for 7 days. Legacy codes can also be paused, resumed or deleted. New codes are not created here any more; use Registration gifts in Billing.

> [!NOTE]
> New accounts no longer receive App permissions from Aryuki Account. Gifts are set up under **Gifts** in Billing; gift codes are redeemed in Billing after signing in, not entered at sign-up. Legacy App permissions already granted are unchanged.

## Apps {#apps}

### Register an App {#register-app}

1. Open **Applications** and select **Register an App**.
2. Follow the three steps — **Configure** (App name, App ID and exact HTTPS callback URLs), **Pricing** (the commercial model) and **Review**.
3. Submit. The App appears as **Registration pending** until Billing has synchronised it, then as **V2**.

Prices and products for the new App are set in Billing (**Commercial setup in Billing**).

### Convert a Legacy App {#convert}

Legacy Apps use per-person permissions in Aryuki Account. Select **Convert to V2** on the App to move it to Billing-managed access. Existing permissions are honoured during conversion; the App ID and people's IDs stay the same.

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

### Your own sign-in {#my-security}

**My sign-in and security** manages your administrator passkeys and 2-Step Verification. Keep at least two ways to sign in.

## Statistics {#statistics}

**Statistics** shows new accounts by sign-up method (daily or monthly, Asia/Hong_Kong time) and, when visitor analytics are set up, page visits and sign-ins over the last 7 days by App, browser and country or region.
