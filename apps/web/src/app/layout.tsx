import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { Suspense, type ReactNode } from "react";
import { cookies } from "next/headers";
import "./globals.css";
import { ThemeProvider } from "@/components/app/theme-provider";
import { parseTheme, themeColors, themeCookieName } from "@/lib/app/theme.mjs";
import { PwaRegister } from "@/components/pwa-register";
import { NavigationTiming } from "@/components/app/navigation-timing";
import { NavigationFeedback } from "@/components/app/navigation-feedback";
import { DirtyNavigationGuard } from "@/components/app/dirty-navigation-guard";
import { NetworkStatus } from "@/components/app/network-status";
import { AppShell } from "@/components/app/app-shell";
import { ApplicationBootLoading, ApplicationReadySignal } from "@/components/app/application-loading";
import { getAuthenticatedProfile } from "@/lib/auth/session";
import { getBadgeState } from "@/lib/business/queries";
import { badgeAction } from "@/lib/notifications/badge-state.mjs";
import { iosStartupImages } from "@/lib/app/ios-startup.mjs";

// Full variable fonts from inter-ui 4.1.1 and geist 1.10.0 (OFL in ./fonts).
const Inter = localFont({
  src: "./fonts/InterVariable.woff2",
  variable: "--font-inter",
  weight: "100 900",
  display: "swap",
});

const GeistMono = localFont({
  src: "./fonts/GeistMono-Variable.woff2",
  variable: "--font-geist-mono",
  weight: "100 900",
  display: "swap",
});

const baseMetadata: Metadata = {
  title: "Quản lý vay cá nhân",
  description: "Quản lý khoản đi vay, cho vay và dòng tiền cá nhân.",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, statusBarStyle: "default", title: "Quản Lý Vay" },
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "16x16 32x32" },
      { url: "/icons/favicon-16.png", sizes: "16x16", type: "image/png" },
      { url: "/icons/favicon-32.png", sizes: "32x32", type: "image/png" },
    ],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
};

export async function generateMetadata(): Promise<Metadata> {
  const preference = parseTheme((await cookies()).get(themeCookieName)?.value);
  return { ...baseMetadata, appleWebApp: {
    capable: true, statusBarStyle: "default", title: "Quản Lý Vay",
    startupImage: iosStartupImages(preference),
  } };
}

export async function generateViewport(): Promise<Viewport> {
  const cookieStore = await cookies();
  return { themeColor: themeColors(cookieStore.get(themeCookieName)?.value) };
}

import { PrivacyProvider } from "@/components/app/privacy-provider";

async function ResolvedApplication({ children }: { children: ReactNode }) {
  // The RLS-protected count does not depend on the profile query. Start both together;
  // neither identity nor badge is rendered until the profile has been validated.
  const [profile, cookieStore, badge] = await Promise.all([
    getAuthenticatedProfile(), cookies(), getBadgeState(),
  ]);
  const showAppShell = Boolean(profile && !profile.must_change_password);
  // Unknown is not zero: a failed count or missing session leaves the icon badge untouched.
  const unreadCount = showAppShell ? badge?.count ?? null : null;
  // This records the server decision only, never the count or an OS acknowledgement.
  const decision = badgeAction(unreadCount, showAppShell);
  const outcome = decision === "skip" ? (showAppShell ? "skip_error" : "skip_unauth") : decision;
  console.info("badge.sync", JSON.stringify({ source: "layout", outcome }));

  return <PrivacyProvider initialPrivacy={cookieStore.get("qlv_privacy_mode")?.value !== "false"}>
    <ApplicationReadySignal />
    <a className="skip-link" href="#main-content">Bỏ qua đến nội dung chính</a>
    <PwaRegister unreadCount={unreadCount} authenticated={showAppShell} revision={badge?.revision ?? null} scope={badge?.scope ?? null} />
    <NetworkStatus />
    <Suspense fallback={null}><NavigationFeedback /><NavigationTiming /></Suspense>
    {showAppShell && profile ? <AppShell profile={profile} unreadCount={unreadCount}>{children}</AppShell> : children}
  </PrivacyProvider>;
}

export default async function RootLayout({ children }: Readonly<{ children: ReactNode }>) {

  const preference = parseTheme((await cookies()).get(themeCookieName)?.value);
  return (
    <html
      lang="vi"
      data-theme={preference}
      className={`${Inter.variable} ${GeistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <ThemeProvider initialPreference={preference}>
        <DirtyNavigationGuard />
        <ApplicationBootLoading />
        <noscript><style>{`.application-boot-loading{display:none!important}`}</style></noscript>
        <Suspense fallback={null}><ResolvedApplication>{children}</ResolvedApplication></Suspense>
        </ThemeProvider>
      </body>
    </html>
  );
}
