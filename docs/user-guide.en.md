# User guide

> Updated: 2026-12-10

Your Aryuki Account is one sign-in for every Aryuki App and for Billing. Manage it at `accounts.aryuki.com`.

## Get started {#get-started}

### Sign in {#sign-in}

1. Open the [sign-in page](/login). If you came from an App, you go back to it afterwards.
2. Enter your email address or username and your password, then select **Sign in**.

**Other ways to sign in:** **Continue with Google**, **Continue with GitHub**, **Sign in with a passkey**, or **Email me a sign-in code instead**. With an email code, enter the six-digit code from the email; a countdown shows when you can ask for another.

> [!NOTE]
> After many attempts from the same network, or when a request looks automated, a **Confirm you’re human** step appears. Complete it to continue.

### Create an account {#register}

1. Open the [registration page](/register).
2. Enter your email, username, full name and password. A registration code is optional; an email invitation fills in your email and code for you.
3. Complete the human check, then open the verification email and follow the link.

Your password needs at least eight characters, both letters and numbers, and must reach **Medium** or **High** on the strength indicator. The form checks every field before the human check, so you can fix mistakes on the same page.

If external registration is closed, or your email domain is not allowed, contact an administrator.

### Find your way around {#account-pages}

After signing in you land on **Aryuki Account** at `accounts.aryuki.com/user/0` (the number is explained under [Account addresses](#account-addresses)). The menu on the left (tabs on phones) has:

| Page | What it is for |
| --- | --- |
| **Home** | Your name and picture, a settings search, shortcuts, the Security Checkup and accounts on this browser |
| **Personal info** | Picture, name, birthday, username, email, registration code and account details |
| **Security & sign-in** | Recent activity, 2-Step Verification, passkeys, password, recovery codes, recovery email, linked sign-in methods and devices |
| **Connections** | Google and GitHub sign-in, and the Apps you use with this account |
| **Notifications** | Messages about your account, Billing and Apps |
| **Payments & subscriptions** | Opens Billing with this account |

Older addresses such as `/account/security` still work and open the matching page.

## Profile and email {#profile}

### Change your name, photo or birthday {#edit-profile}

Open **Personal info** and choose the item to change. You can position and scale an uploaded photo; the original is kept so you can crop it again. Removing a photo brings back the default picture made from your name, and you can undo that for 30 minutes.

New Google or GitHub accounts may start with the provider’s picture. Linking a provider to an existing account does not change your picture.

### Change your email or password {#email-password}

- **Email:** **Personal info → Email**. Your old address keeps working until the new one is confirmed.
- **Password:** **Security & sign-in → Password**. If you signed up with Google or GitHub, you can add a password here.

### Use a registration code {#registration-code}

Open **Personal info → Register code** and enter the code. It updates the Apps and limits linked to that code. Each code works once; administrators decide what it includes.

## Keep your account secure {#security}

### Turn on 2-Step Verification {#two-step}

1. Open **Security & sign-in → 2-Step Verification**.
2. Set up at least one second step:
   - **Passkeys and security keys** — phishing-resistant; recommended.
   - **Authenticator app** — an app that shows 6-digit codes.
   - **Email codes** — convenient, but less secure.
3. Turn 2-Step Verification on. You receive ten **backup codes**; store them offline.

**Expected result:** Your other devices are signed out, and the next sign-in asks for a second step.

Set up more than one second step so you can still sign in if you lose one. Your last second step cannot be removed while 2-Step Verification is on. Turning it off keeps your second steps and deletes your backup codes.

### Manage passkeys {#passkeys}

Open **Security & sign-in → Passkeys** to create, rename or delete up to five passkeys. Support depends on your device and browser.

### Verify it’s you {#verify}

Some changes ask you to confirm it’s you first: changing your email, adding a password, changing 2-Step Verification or your authenticator, creating or deleting passkeys, and linking or unlinking Google or GitHub. If you signed in or verified recently, nothing extra is asked. Otherwise **Verify it’s you** offers the methods your account has, then returns you to where you were. After unusual activity, the check comes sooner and may accept only a passkey or authenticator app.

### Review devices and sign out {#devices}

Open **Security & sign-in → Your devices**. Sessions are grouped by device, with IP address, browser, operating system, the Apps used, sign-in time and last activity. You can:

- sign out a single session;
- sign out every session on one device;
- choose **Sign out everywhere**, and tick **Also sign out this device** to include the browser you are using.

Apps signed in through a removed session must sign in again. **Recent security activity** lists sign-ins, password and email changes, 2-Step Verification changes, sign-outs and administrator actions on your account. It records the time, a short description and the IP address — never codes or secrets.

### Security alerts {#alerts}

When something unusual happens, such as a sign-in from a new country with an automated browser, you get a notification and an email. Orange is a warning; red is critical. If it wasn’t you, review your devices and change your password. To protect your account, an administrator can temporarily pause security changes, App sign-in or the whole account; you are told when that happens.

### If you lose access {#recover}

- **Forgot your password:** enter your linked email on the [forgot-password page](/forgot-password) and use the emailed link before it expires. Without a linked email, contact an administrator.
- **Lost every second step and your backup codes:** contact the administrator. After confirming your identity (for example, a reply from your verified email), they can reset 2-Step Verification. A reset turns it off, removes the authenticator and backup codes (passkeys stay), signs out every session, emails you and appears in your security activity.

## Multiple accounts {#multiple-accounts}

### Add and switch accounts {#switch}

You can stay signed in to up to five accounts in one browser. Open the avatar menu in Aryuki Account or Billing:

- **Add another account** signs in another account without signing out the others.
- Choose an account in the list to switch. No password is needed; the page you were on stays open for the new account.
- **Manage your Aryuki account** opens the account pages.

Each account stays signed in for up to 7 days after you last proved it's you: signing in, or confirming with your password, an email code, a passkey or 2-step verification. Each confirmation starts the 7 days again. After that, sign in to that account again.

When you connect an AI app, you choose which account to connect, and the permission page shows that account. Select **Use another account** to switch or to sign in to a different one.

Two tabs can show two different accounts at once. **Default** marks the account other Apps use; choosing an account in the menu makes it the default. Accounts never merge data, and an App open in another tab notices the switch and asks you to continue with the new account.

### Account addresses {#account-addresses}

Each signed-in account gets a number in this browser: `/user/0`, `/user/1` and so on. The number stays the same while you remain signed in. A number is never reused after sign-out, so an old link never opens a different account; it shows **This account isn’t signed in** instead. After you sign out of every account, numbering starts again at 0. The number is not a password and does not work in another browser.

### Sign out {#sign-out}

- **Sign out of this account** signs out only that account; you then choose which account to use next.
- **Sign out of all accounts** signs out every account in this browser.

Signing out lasts until you sign in again: the sign-in page never signs an account back in by itself, and Google or GitHub always asks you to choose an account. Signing out of Aryuki does not sign you out of Google or GitHub.

## Apps, Billing and email {#apps}

### Linked sign-in methods {#linked}

Use **Connections → Linked sign-in methods** to connect or remove Google or GitHub. Removing one does not delete your account or email. Keep at least one sign-in method you can use.

### Apps and access {#app-access}

New Apps use V2: Billing decides access through purchases, plans and gifts. Older Apps keep their own permissions until an administrator converts them; your App IDs and access carry over. While your Aryuki session is valid, V2 Apps renew their own session in the background. When you sign in to an App, it receives your profile (name, username, email, photo and your account ID) to show who is signed in.

If an App can't be opened yet, Aryuki Account explains why instead of an error:

| You see | What to do |
| --- | --- |
| **Buy this App to open it** | Buy it in the Billing Store; it then opens with this account. [Learn more](https://billing.aryuki.com/user/docs/en/payments.html#buy) |
| **A plan is needed for this App** | Choose a plan in the Store, then open the App again. [Learn more](https://billing.aryuki.com/user/docs/en/payments.html#subscribe) |
| **Your gift is being redeemed** | A gift is giving you this App; keep the page open. When it arrives, select **Explore …**. [Learn more](https://billing.aryuki.com/user/docs/en/payments.html#gift-arrival) |
| **This App is invitation only** | Ask the App's administrator for access |
| **App access is on hold for this account** | An administrator paused App access while reviewing your account; contact support |

### Billing and notifications {#billing}

Select **Payments & subscriptions**, or go to `https://billing.aryuki.com/user`, to buy Apps and manage subscriptions. The bell shows notifications shared by Aryuki Account and Billing. See the [Billing user guide](https://billing.aryuki.com/user/docs/en) for purchases, refunds and usage.

### Emails from Aryuki Account {#email}

Messages come from **Auth Center** (noreply@accounts.aryuki.com) in English. If a message to your address bounces or is reported as spam, further messages are paused so the failure does not repeat; ask an administrator to release the address once it works again.

## Troubleshooting {#troubleshooting}

| Problem | What to do |
| --- | --- |
| Email code or verification message missing | Check spam and the address spelling, then wait for the resend countdown |
| Sign-in failed | Check your email or username and password; reset your password if needed |
| An App says you have no access | See [Apps and access](#app-access) for what each message means, or check **My Apps** in Billing for V2 Apps |
| Suspicious activity | Change your password and choose **Sign out everywhere** |
| A link shows “This account isn’t signed in” | Sign in to that account again, or switch to another account |
