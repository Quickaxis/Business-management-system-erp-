import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import { Geist_Mono, Inter } from "next/font/google";
import { PwaRegister } from "@/components/pwa/pwa-register";
import { CapacitorShellBoot } from "@/components/mobile/capacitor-bridge";
import "./globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  display: "swap",
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: {
    default: "BizFlow — Modern Business Management Platform",
    template: "%s · BizFlow",
  },
  description:
    "Modern business management platform for multi-business cash flow, people, leads, projects, tasks, and operations.",
  applicationName: "BizFlow",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "BizFlow",
  },
  icons: {
    icon: [
      { url: "/icons/favicon-64.png", sizes: "64x64", type: "image/png" },
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
    ],
    shortcut: ["/icons/favicon-64.png"],
    apple: [
      {
        url: "/icons/apple-touch-icon.png",
        sizes: "180x180",
        type: "image/png",
      },
    ],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#030116",
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${inter.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full bg-[var(--background)] text-[var(--foreground)]">
        <PwaRegister />
        <Suspense fallback={null}>
          <CapacitorShellBoot />
        </Suspense>
        {children}
      </body>
    </html>
  );
}
