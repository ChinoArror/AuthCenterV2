import AdminVerifyPage from './admin/AdminVerifyPage';
import { McpConsentPage, McpVerifyPage } from './McpAgents';
import AppAccessPage from './AppAccessPage';
import React, { useEffect } from 'react';
import { Routes, Route, useLocation, Navigate } from 'react-router-dom';
import UserProfile from './UserProfile';
import AppDetails from './AppDetails';
import UserLogin from './UserLogin';
import AccountChooser from './AccountChooser';
import UserArea, { LegacyAccountRedirect, UserIndexRedirect } from './UserArea';
import { TestIdentityDevPage } from './TestAccess';
import { AdminDocsPage, DocsLanguageRedirect, SubappDocsPage, UserDocsPage } from './DocsPages';
import { TestIdentityPreview } from './TestIdentityPreview';
import LegalFooter from './LegalFooter';
import PrivacyPolicy from './PrivacyPolicy';
import { trackGoogleAnalyticsPageView } from './googleAnalytics';
import AdminConsole from './admin/AdminConsole';
import {
  AdminSecurityPage,
  EmailLoginPage,
  MfaChallengePage,
  ForgotPasswordPage,
  LandingPage,
  RegisterEmailPage,
  ResetPasswordPage,
  VerifyEmailNoticePage,
  WelcomeNewUserPage,
} from './EmailAuthPages';

// The administration console lives in ./admin (grouped navigation, Users, Apps, Overview, Statistics).

function LegacyUuidRoute() {
  const location = useLocation();
  return /^\/[0-9a-f-]{36}\/?$/i.test(location.pathname) ? <LegacyAccountRedirect /> : <LandingPage />;
}

export default function App() {
  const location = useLocation();
  useEffect(() => {
    if (location.pathname === '/privacy') window.scrollTo(0, 0);
  }, [location.pathname]);
  useEffect(() => {
    trackGoogleAnalyticsPageView(location.pathname);
  }, [location.pathname]);

  const isProfileMatch = location.pathname.match(/^\/@([^/]+)\/?$/);
  const footerIsRenderedByPage = location.pathname === '/' || location.pathname === '/dash'
    || ['/login', '/accounts/choose', '/register', '/register/code', '/register/email', '/welcomenewuser', '/verify-email', '/forgot-password', '/reset-password', '/mfa/challenge'].includes(location.pathname);

  if (isProfileMatch) {
    return (
      <div className="ac-page-shell">
        <Routes>
          <Route path={location.pathname} element={<UserProfile usernameOverride={decodeURIComponent(isProfileMatch[1])} />} />
        </Routes>
        <LegalFooter />
      </div>
    );
  }

  const routes = (
    <Routes>
      <Route path="/" element={<LandingPage />} />
      <Route path="/dash/verify" element={<AdminVerifyPage />} />
      <Route path="/app-access" element={<AppAccessPage />} />
      <Route path="/dash" element={<AdminConsole />} />
      <Route path="/dev/docs" element={<DocsLanguageRedirect />} />
      <Route path="/dev/docs/en" element={<SubappDocsPage />} />
      <Route path="/dev/docs/ja" element={<SubappDocsPage />} />
      <Route path="/dev/docs/:docSlug" element={<DocsLanguageRedirect />} />
      <Route path="/dev/docs/zh/:docSlug" element={<DocsLanguageRedirect />} />
      <Route path="/dev/docs/en/:docSlug" element={<SubappDocsPage />} />
      <Route path="/dev/docs/ja/:docSlug" element={<SubappDocsPage />} />
      <Route path="/dev/:name" element={<TestIdentityDevPage />} />
      <Route path="/preview" element={<TestIdentityPreview />} />
      <Route path="/admin/passkey" element={<Navigate to="/dash?tab=my-security" replace />} />
      <Route path="/admin/security" element={<AdminSecurityPage />} />
      <Route path="/privacy" element={<PrivacyPolicy />} />
      <Route path="/login" element={<EmailLoginPage />} />
      <Route path="/accounts/choose" element={<AccountChooser />} />
      <Route path="/oauth/consent" element={<McpConsentPage />} />
      <Route path="/oauth/verify" element={<McpVerifyPage />} />
      <Route path="/mfa/challenge" element={<MfaChallengePage />} />
      <Route path="/register/email" element={<Navigate to="/register" replace />} />
      <Route path="/register/code" element={<Navigate to="/register" replace />} />
      <Route path="/register" element={<RegisterEmailPage />} />
      <Route path="/welcomenewuser" element={<WelcomeNewUserPage />} />
      <Route path="/verify-email" element={<VerifyEmailNoticePage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/account/security" element={<LegacyAccountRedirect to="security" />} />
      <Route path="/account/notifications" element={<LegacyAccountRedirect to="notifications" />} />
      <Route path="/user/docs" element={<DocsLanguageRedirect />} />
      <Route path="/user/docs/zh" element={<DocsLanguageRedirect />} />
      <Route path="/user/docs/en" element={<UserDocsPage />} />
      <Route path="/user/docs/ja" element={<UserDocsPage />} />
      <Route path="/user/docs/en/admin" element={<AdminDocsPage />} />
      <Route path="/user/docs/ja/admin" element={<AdminDocsPage />} />
      <Route path="/user" element={<UserIndexRedirect />} />
      <Route path="/user/:index/*" element={<UserArea />} />
      <Route path="/users/*" element={<UserLogin />} />
      <Route path="/session" element={<LegacyAccountRedirect to="security/devices" />} />
      <Route path="/:uuid/edit" element={<LegacyAccountRedirect to="personal-info" />} />
      <Route path="/:uuid/change-password" element={<LegacyAccountRedirect to="security/password" />} />
      <Route path="/:uuid/passkey" element={<LegacyAccountRedirect to="security/passkeys" />} />
      <Route path="/:uuid" element={<LegacyUuidRoute />} />
      <Route path="/app/:appId" element={<AppDetails />} />
      <Route path="/*" element={<LandingPage />} />
    </Routes>
  );
  if (footerIsRenderedByPage) return routes;
  return <div className="ac-page-shell">{routes}<LegalFooter className={location.pathname.startsWith('/app/') ? 'ac-app-details-footer' : ''} /></div>;
}
