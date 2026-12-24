import type { Metadata } from "next";
import "./globals.css";
import "./agent.css";
import { MarketProvider } from '@/components/MarketHistory';
import { PrivacyBoundary } from '@/components/Privacy';
import NavBar from "./NavBar";
import { AuthProvider } from "@/components/AuthProvider";

export const metadata: Metadata = {
  title: "AXIA · 个人资产管理",
  description: "记录账户、持仓、交易和资产快照",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN" className="h-full antialiased scroll-smooth">
      <body className="min-h-full flex flex-col text-zinc-900 pb-20 md:pb-0">
        <AuthProvider>
          <NavBar />
          <div className="flex-1 w-full"><MarketProvider><PrivacyBoundary>{children}</PrivacyBoundary></MarketProvider></div>
        </AuthProvider>
      </body>
    </html>
  );
}
