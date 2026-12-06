# User guide

> Updated: 2026-12-07

Use `accounts.aryuki.com` to sign in, manage your account or read the guides. For an existing app, continue using its current sign-in entry point.

## Sign in

Open the [sign-in page](/login) to use your email address or username and password. You can also sign in with an email code, passkey, Google, or GitHub. After requesting an email code, enter the six-digit code; a countdown shows when you can request another.

When you arrive from a subapp, Auth Center returns you to that app after sign-in.

## Register and verify your email

On the [registration page](/register), enter your email, username, full name, and password. A registration code is optional. An email invitation pre-fills your email and code. Complete the human check and email verification as prompted. If external registration is closed, contact an administrator.

Your password must be at least eight characters, include both letters and numbers, and reach Medium or High on the three-segment strength indicator. The form checks your email, username, full name, password, and optional registration code before the human-verification step, so you can fix errors on the same page.

If the verification email does not arrive, check your spam folder, then use Resend on the verification page. Registration codes and invitation links have their own usage and expiration limits.

## Recover your password

Enter your linked email on the [forgot-password page](/forgot-password). Use the emailed link before it expires to set a new password. If your account has no linked email, contact an administrator.

## Your account pages

After signing in you land on **Aryuki Account** at `accounts.aryuki.com/user/0` (the number is explained under [Multiple accounts](#multiple-accounts)). The left menu (a row of tabs on phones) has:

- **Home**: your name and picture, a search box for settings, shortcuts, a Security Checkup and the accounts signed in on this browser.
- **Personal info**: picture, name, birthday, username, email, registration code and account details.
- **Security & sign-in**: recent security activity, 2-Step Verification, passkeys, password, recovery codes, recovery email, linked sign-in methods and your devices. Each opens its own page with a back arrow.
- **Connections**: Google and GitHub sign-in, and the Apps you use with this account.
- **Notifications**: messages about your account, Billing and Apps.
- **Payments & subscriptions**: opens Billing with this account.

Older addresses such as `/account/security` still work and open the matching page.

## Manage your profile

Open **Personal info** and choose the picture, name or birthday to change your full name, birthday, or avatar. You can position and scale an uploaded image; the original is retained so you can crop it again later. Removing a custom avatar restores the name-based default avatar. The page offers a 30-minute restore option.

New Google or GitHub accounts may initially use the provider avatar. Linking a provider to an existing account does not change its avatar. You can upload your own image or restore the name-based default from your profile.

## Email, password, and sign-in methods

Choose **Personal info → Email** to add or change an email address. Your old address stays in place until the new one is confirmed. Choose **Security & sign-in → Password** to update your password (or to add one if you signed up with Google or GitHub).

Use **Connections → Linked sign-in methods** to connect Google or GitHub, or remove an existing connection. Google and GitHub always ask which of their accounts to use. Removing a sign-in provider does not delete your account or its email address. Keep at least one sign-in method you can access.

Manage passkeys under **Security & sign-in → Passkeys**: create, rename or delete up to five. Support depends on your device and browser.

## Registration codes and app permissions

Choose **Personal info → Register code** to enter a code. Applying it updates the associated app permissions and quotas. Each code can be used only once. Administrators configure which apps and quotas are available.

## Devices, sessions and security activity

Open **Security & sign-in → Your devices** to see every signed-in session, grouped by device. Each session shows the IP address, browser and operating system, the Apps used with it, when it signed in, its last activity and whether it is current. You can:

- sign out a single session;
- sign out every session on one device;
- choose **Sign out everywhere**. Tick **Also sign out this device** to include the browser you are using.

Apps that were signed in through a removed session lose access and must sign in again.

**Security & sign-in → Recent security activity** lists sign-ins, password and email changes, two-step verification changes, session sign-outs and actions taken by an administrator on your account. Only the time, a short description and the IP address are shown; no codes or secrets are recorded.

## Troubleshooting

- Email code or verification message missing: check spam and the address spelling, then wait for the resend countdown.
- Sign-in failed: check your email or username, password, and verification status. Use a password-reset email if needed.
- An app is unavailable: ask its administrator to check your app permission and quota.
- Suspicious account or device activity: change your password and sign out of all devices promptly.

## V2.4 compatibility note

Use your normal account to sign in. Test Access is a separate access workflow. The V2 rollout adds independently managed billing and App entitlements after stage acceptance.

## 2-Step Verification

Open **Security & sign-in → 2-Step Verification**. The page lists every second step and whether it is set up:

- **Passkeys and security keys**: a registered passkey counts as a second step. Phishing-resistant; recommended.
- **Authenticator app**: set up, change or remove an app that shows 6-digit codes.
- **Email codes**: a code sent to your verified email. Convenient, but less secure.
- **Backup codes**: ten one-time codes, created when you turn 2-Step Verification on. Store them offline.

You can turn 2-Step Verification on once at least one second step is set up. We recommend setting up all of them so you can still sign in if you lose one. Turning it on signs out your other devices. Your last second step cannot be removed while 2-Step Verification is on: add another one, or turn it off first. Turning it off keeps your second steps set up and deletes your backup codes.

If you lose every second step and your backup codes, contact the administrator. After verifying your identity (for example through a reply from your verified email address), the administrator can reset 2-Step Verification. A reset turns it off, removes the authenticator and backup codes (passkeys stay), signs out every session, sends you an email and appears in your security activity.

## Verify it’s you

Some changes ask you to confirm it’s you first: adding or changing your email, adding a password, changing 2-Step Verification or your authenticator app, creating or deleting passkeys, and linking or unlinking Google or GitHub. If you signed in or verified recently, nothing extra is asked. Otherwise a **Verify it’s you** page offers the ways available for your account (passkey, authenticator app, password or an email code) and then returns you to the page you were on. When we notice unusual activity, the check is required sooner and may accept only a passkey or authenticator app.

## Security alerts and human verification

When we notice unusual activity, such as a sign-in from a new country together with an automated browser, you receive a notification and an email. Orange marks a warning; red marks a critical alert. Review your devices and change your password if it wasn’t you. To protect your account, an administrator can temporarily pause some functions (security changes, App sign-in, or the whole account); you are notified when that happens.

Sign-in and registration pages no longer show a human check by default. After many attempts from the same network, or when a request looks automated, a separate **Confirm you’re human** step appears; complete it to continue.

## App versions and access

New Apps use V2. Older Apps can use their compatible sign-in and authorization until an administrator converts them. App IDs and user UUIDs stay the same. Billing honors verified permanent access after conversion. While the central session is valid, the V2 App can renew its App session in the background.
## Billing and notifications

Use **Payments & subscriptions** in Aryuki Account or visit `https://billing.aryuki.com/user` to open your workspace. Access grants determine whether you see your account or Billing administration. The bell shows shared unread notifications. Use the account menu to open AuthCenter profile and security settings.

## Multiple accounts

You can stay signed in to up to five accounts in the same browser. Open the avatar menu in Auth Center or Billing:

- **Add another account** signs in another account without signing out the others.
- Choose an account in the list to switch to it. No password is needed, because each account already has its own signed-in session on this browser. The page you were on stays open for the new account.
- **Manage your Aryuki account** opens the account pages.
- **Sign out of this account** signs out only that account. Your other accounts stay signed in; you then choose which one to use next.
- **Sign out of all accounts** signs out every account on this browser.

**Account addresses.** Each signed-in account gets a number for this browser: `/user/0`, `/user/1` and so on. The number stays the same while you remain signed in, even when you add more accounts. When you sign out of an account its number is not reused, so an old link or browser tab never opens a different account; it shows **This account isn’t signed in** instead. After you sign out of every account, numbering starts again at 0. The number is only part of the address: it is not a password or a key, and it does not work in another browser.

Two browser tabs can show two different accounts at the same time. **Default** in the account list marks the account other Apps use; choosing an account in the menu makes it the default.

**Signing out is final until you sign in again.** After you sign out of an account, the sign-in page never signs it back in by itself, and Google or GitHub sign-in always asks you to choose an account. Signing out of an Aryuki account does not sign you out of Google or GitHub.

Accounts are kept strictly separate: switching never merges data, and an App that is open in another tab notices the change and asks you to continue with the new account. Apps that ask you to **Choose an account** show the same list.

## Email delivery

Auth Center sends English messages from **Auth Center** (noreply@accounts.aryuki.com). Registration is limited to the email domains the administrator allows. If a message to your address bounces or is reported as spam, further messages are paused so the failure does not repeat; ask the administrator to release the address once it works again.
