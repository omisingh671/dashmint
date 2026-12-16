import type { Metadata } from "next";
import "./globals.css";
import Providers from "../components/providers";
import { DEFAULT_THEME, THEME_BOOTSTRAP } from "../lib/theme";

export const metadata: Metadata = {
  title: "DashMint - Dynamic Super Admin Dashboard Generator SaaS",
  description: "DashMint lets you connect MySQL databases, configure visibility, and assign access-controlled dynamic dashboards to team members.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      data-theme={DEFAULT_THEME}
      suppressHydrationWarning
      className="h-full antialiased"
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP }} />
      </head>
      <body className="min-h-full flex flex-col bg-bg-main text-text-main font-sans">
        <Providers>
          {children}
        </Providers>
      </body>
    </html>
  );
}
