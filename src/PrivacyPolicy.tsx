import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';

const PRIVACY_CONTACT = 'yysy.rhy@gmail.com';

function PolicySection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="border-t border-slate-200 py-6 first:border-0 first:pt-0 last:pb-0">
      <h2 className="text-lg font-semibold tracking-tight text-slate-950 sm:text-xl">{title}</h2>
      <div className="mt-3 space-y-3 text-sm leading-7 text-slate-700 sm:text-base">{children}</div>
    </section>
  );
}

export default function PrivacyPolicy() {
  useEffect(() => {
    const previousTitle = document.title;
    document.title = 'Privacy Policy | Aryuki Auth Center';
    return () => { document.title = previousTitle; };
  }, []);

  return (
    <div data-theme="light" className="min-h-dvh bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-5 sm:px-6">
          <Link to="/" className="flex items-center gap-3 text-slate-900 no-underline">
            <span className="grid h-10 w-10 place-items-center rounded-2xl bg-blue-600 text-white">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            </span>
            <span>
              <span className="block text-sm font-semibold">Aryuki Auth Center</span>
              <span className="block text-xs text-slate-500">Privacy Policy</span>
            </span>
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6 sm:py-12">
        <div className="mb-6 rounded-3xl bg-slate-950 px-6 py-8 text-white sm:px-9 sm:py-10">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-blue-300">Updated December 14, 2026</p>
          <h1 className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">Privacy Policy</h1>
          <p className="mt-4 max-w-3xl text-sm leading-7 text-slate-300 sm:text-base">
            This policy explains what Aryuki Auth Center collects, how it uses and shares that information, how long it is kept, and how you can make a privacy request. It covers the Auth Center website, account services, sign-in methods, and single sign-on connections.
          </p>
        </div>

        <article id="english" lang="en" className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-9">
          <PolicySection title="1. Who operates Auth Center">
            <p>This is the privacy policy for Aryuki Auth Center, the account and single sign-on service at accounts.aryuki.com. The service administrator operates it. For privacy questions or requests, contact <a className="font-medium text-blue-700 underline underline-offset-2" href={`mailto:${PRIVACY_CONTACT}`}>{PRIVACY_CONTACT}</a>. This address is also the contact for requests to access, correct, export, unlink, or delete account information.</p>
          </PolicySection>

          <PolicySection title="2. Information we collect">
            <p><strong>Account and profile information.</strong> Depending on how you register or sign in, we process a username, display name, email address and its verification status, account identifier, optional birthday, profile image you upload, account status, and the identity provider you use. We also process password and password-verification information when password sign-in is used. Authorized administrators can reset passwords and may access password records for some legacy or manually managed accounts; do not reuse a password from another service.</p>
            <p><strong>Google sign-in information.</strong> When you choose Google sign-in and grant consent, Auth Center receives your Google account identifier, verified email address, and basic profile information such as your name. For a new account, we may copy your Google profile image to Auth Center storage as its initial avatar. The provider image URL is not saved as an account field. You can replace or remove this avatar from your profile. If the optional birthday permission is enabled for the service and you grant it, Auth Center may also request your complete date of birth from Google People API and save it in your account profile. Auth Center does not request Gmail, Drive, Calendar, or other Google content.</p>
            <p><strong>Other sign-in providers.</strong> If you choose GitHub sign-in, we receive the GitHub account identifier, verified primary email, username, name, and profile-photo URL needed to authenticate or link your account. For a new account, we may copy that image to Auth Center storage as its initial avatar; you may replace or remove it later. Provider access tokens are used to complete sign-in and are not retained for ongoing access.</p>
            <p><strong>Authentication and security information.</strong> We process passkey credential identifiers and public keys, authentication counters, session and refresh-token records, sign-in timestamps, the app you signed in to, and security or verification events. We do not receive your passkey's private key or biometric data; those remain with your device or authenticator.</p>
            <p><strong>Device and request information.</strong> Requests may include an IP address, browser or device user-agent, approximate country or region, and request time. Session records may store an IP address and browser/device details. Security and registration controls may instead store a keyed hash of an IP address. Security audit entries also store a shortened IP address (the first three parts of an IPv4 address, or the first three groups of an IPv6 address), which identifies a network rather than a single device and is visible only to administrators reviewing the audit log. We use this information for session management, abuse prevention, troubleshooting, and security auditing.</p>
            <p><strong>Usage, permissions, and test-access information.</strong> We record the app identifier, account identifier, event type (for example, sign-in or page access), country, browser/device category, duration, and quota usage. Administrators may configure app permissions and limits. If an administrator creates a temporary test identity, we process its label, permitted apps, expiry, session activity, API path and method, response status, and usage records.</p>
            <p><strong>Support and email information.</strong> We process the email address and the content needed to deliver account verification, sign-in codes, password resets, email-change confirmations, and security notices. We also process your privacy or support request and the information you choose to include.</p>
          </PolicySection>

          <PolicySection title="3. How Google user data is used">
            <p>Google sign-in requests the <code className="rounded bg-slate-100 px-1.5 py-0.5 text-[0.9em]">openid</code>, <code className="rounded bg-slate-100 px-1.5 py-0.5 text-[0.9em]">email</code>, and <code className="rounded bg-slate-100 px-1.5 py-0.5 text-[0.9em]">profile</code> scopes. The optional birthday scope is requested only when enabled by the service and shown in Google's consent flow. We use the resulting account identifier and verified email to authenticate you, create or link your Auth Center account, and prevent duplicate or unauthorized account access. Name and profile information are used to identify and populate your Auth Center account. A birthday, if requested and returned, is saved as profile information.</p>
            <p>We store the Google account identifier, verified email, name, and optional birthday in the Auth Center account database for account operation. For newly created accounts, a copy of the Google profile image may be stored in Cloudflare R2 as the initial avatar; an already registered account's avatar is not changed. You may replace the avatar or restore the default name-based avatar. The authorization code and Google access token are used by the server only to complete sign-in and, when enabled, retrieve a birthday; we do not retain Google access or refresh tokens for ongoing access.</p>
            <p>Google user data is used only to provide or maintain the user-facing account, authentication, account-linking, and single sign-on features you request. If you choose to sign in to a connected application, the relevant identity claims described below may be sent to that application's approved callback. Otherwise, Google profile data is not disclosed to other recipients except Cloudflare as our hosting and database infrastructure provider. We do not sell Google user data, use it for advertising, credit decisions, or train generalized AI or machine-learning models.</p>
            <p>For more details about Google's handling of your Google Account information, read the <a className="font-medium text-blue-700 underline underline-offset-2" href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">Google Privacy Policy</a> and the <a className="font-medium text-blue-700 underline underline-offset-2" href="https://developers.google.com/terms/api-services-user-data-policy" target="_blank" rel="noreferrer">Google API Services User Data Policy</a>.</p>
          </PolicySection>

          <PolicySection title="4. Why we use information">
            <ul className="list-disc space-y-2 pl-5">
              <li>Create and maintain accounts; verify email; authenticate password, Google, GitHub, and passkey sign-ins; and provide account recovery.</li>
              <li>Provide single sign-on to the application you choose, enforce its access permissions, and return the identity claims needed for that sign-in.</li>
              <li>Show and manage profile information, sessions, passkeys, app access, security settings, and quotas.</li>
              <li>Send transactional account and security messages, respond to support and privacy requests, and operate the service.</li>
              <li>Protect accounts and applications, detect abuse, enforce rate limits, troubleshoot errors, and maintain audit and usage statistics.</li>
              <li>Meet legal obligations and establish, exercise, or defend legal claims where necessary.</li>
            </ul>
            <p>Where applicable law requires a legal basis, processing is based on providing the service you request, our legitimate interests in operating and securing Auth Center, your consent for optional provider permissions, or compliance with a legal obligation.</p>
          </PolicySection>

          <PolicySection title="5. When information is shared">
            <p><strong>Cloudflare.</strong> Auth Center uses Cloudflare Workers and related infrastructure for hosting, database and image storage, request security, Turnstile abuse prevention, service analytics, and transactional email. Cloudflare may process request, account, and Google-derived profile data as needed to host and operate the service. See <a className="font-medium text-blue-700 underline underline-offset-2" href="https://www.cloudflare.com/privacypolicy/" target="_blank" rel="noreferrer">Cloudflare's Privacy Policy</a>.</p>
            <p><strong>Applications you choose to access.</strong> Only when you continue from Auth Center to a registered application, we send a signed, time-limited authentication token to that application's approved callback. Depending on the account and sign-in flow, it can contain your Auth Center account identifier, username, name, email and verification status, role, authentication provider, avatar URL, and session identifier, including Google-derived name or email used to identify you. The receiving application then handles that information under its own privacy policy.</p>
            <p><strong>Identity providers.</strong> Google or GitHub processes your sign-in request under its own terms and privacy notice. Auth Center sends the provider the information required to complete the authorization request and receives only the profile data described above.</p>
            <p><strong>Legal and safety reasons.</strong> We may disclose information when required by law or valid legal process, or when reasonably necessary to protect users, the service, or another person's rights and safety.</p>
            <p>These service providers and the application you explicitly choose are the only routine recipients of the information described above. We do not sell or rent personal information, disclose Google user data to data brokers or advertisers, or use it for targeted, personalized, or interest-based advertising. We may also disclose information for the legal and safety reasons described above.</p>
          </PolicySection>

          <PolicySection title="6. Cookies and browser storage">
            <p>Auth Center uses essential, first-party storage to keep you signed in and complete secure sign-in flows. This includes HTTP-only session and refresh cookies, short-lived OAuth state cookies, and temporary browser storage used by administrator authentication, passkey setup, and your theme preference. Clearing browser storage may sign you out or make account features unavailable.</p>
            <p><strong>Google Analytics 4.</strong> The Google tag with measurement ID <code className="rounded bg-slate-100 px-1.5 py-0.5 text-[0.9em]">G-9NV66HSM65</code> loads whenever this website is opened and records page-view analytics. This website does not show an in-product analytics consent or choice prompt. You can block analytics through browser settings or Google's <a className="font-medium text-blue-700 underline underline-offset-2" href="https://tools.google.com/dlpage/gaoptout" target="_blank" rel="noreferrer">Google Analytics opt-out browser add-on</a>.</p>
            <p>For navigation within this single-page app, we send page-view events containing a generalized route, generic page label, and a sanitized referrer. Query strings, URL fragments, account identifiers in dynamic routes, account profile data, sign-in tokens, passwords, and form contents are not included in these manually sent page-view events. We do not set an Analytics user ID. Google Signals and advertising personalization signals are disabled in the tag configuration. Other automatic interaction events may depend on the measurement settings in the Google Analytics property.</p>
            <p>Google Analytics may process event timestamps, session statistics, browser and device information, and approximate location. It may use first-party <code className="rounded bg-slate-100 px-1.5 py-0.5 text-[0.9em]">_ga</code> cookies or related identifiers to distinguish pseudonymous browsers and sessions. For GA4, Google says it uses an IP address at collection to derive approximate location and discards the IP address before logging the data. Google processes analytics data under its own terms and privacy information; see <a className="font-medium text-blue-700 underline underline-offset-2" href="https://support.google.com/analytics/answer/11593727" target="_blank" rel="noreferrer">what Google Analytics collects</a> and <a className="font-medium text-blue-700 underline underline-offset-2" href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">Google's Privacy Policy</a>. We do not use advertising cookies or cross-site ad tracking.</p>
          </PolicySection>

          <PolicySection title="7. Retention">
            <p>We keep account and profile information while the account remains active and for as long as needed to provide the service, resolve disputes, meet legal duties, and protect account security. If you request account deletion, we delete or de-identify account information that no longer needs to be kept, subject to legal, security, and operational records that must be retained.</p>
            <p>Session access expires according to the account's configured lifetime and can be revoked earlier. Unverified pending registrations are automatically removed after 24 hours. Email verification links expire after 24 hours, password-reset links after 30 minutes, one-time login codes after 10 minutes, and OAuth sign-in transactions after 10 minutes. Temporary test identities and sessions end at their configured expiry; related audit or usage records may be retained for security and service reporting.</p>
            <p>We retain analytics and security records only as needed for service operation, fraud prevention, and reporting. Google Analytics event retention follows the retention period configured for the Analytics property; the service administrator can adjust that setting. Google Analytics events are not joined to your Auth Center account by email or a user ID. Backups and provider-held copies may take additional time to expire. You can request access to or deletion of information by contacting us as described above.</p>
          </PolicySection>

          <PolicySection title="8. Your choices and privacy rights">
            <p>You can update supported profile details, manage passkeys, sign out, and review or revoke active sessions through Auth Center account settings. You can also ask us to provide a copy of your data, correct it, delete your account, restrict or object to processing, or unlink a sign-in provider, subject to applicable law and verification of your request.</p>
            <p>To delete Google-derived information or unlink Google sign-in, revoke Auth Center's access in your Google Account settings and email us at <a className="font-medium text-blue-700 underline underline-offset-2" href={`mailto:${PRIVACY_CONTACT}`}>{PRIVACY_CONTACT}</a>. Revoking provider access prevents future authorization but does not by itself delete information already stored in your Auth Center account. Account deletion requests are handled by the service administrator; include the account email or username, and do not send your password or a sign-in code.</p>
            <p>Your rights depend on where you live. Where available, you may also complain to your local data-protection authority. We may ask for information needed to verify your identity before acting on a request.</p>
          </PolicySection>

          <PolicySection title="9. Security and international processing">
            <p>Connections to the website and its services use HTTPS/TLS to protect information in transit. We apply access controls and the security features available in our hosting and identity infrastructure; Google authorization codes and access tokens are used only for the short-lived sign-in flow. Some legacy or manually managed accounts may have password records accessible to an authorized administrator, as disclosed above, so use a unique password. No online service can guarantee absolute security. Cloudflare and identity providers may process information in locations outside your country; where required, appropriate safeguards apply to international transfers.</p>
          </PolicySection>

          <PolicySection title="10. Changes to this policy">
            <p>We may update this policy when the service or its data practices change. We will update the date at the top of this page. If a change materially affects how we use Google user data or other sensitive account information, we will provide notice through the service or an account communication where required.</p>
          </PolicySection>
        </article>


        <p className="px-2 py-6 text-center text-xs leading-6 text-slate-500">
          Google user data is handled according to the Google API Services User Data Policy.
        </p>
      </main>
    </div>
  );
}
