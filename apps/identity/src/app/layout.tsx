import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";

import "~/app/globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-geist-sans" });

export const viewport: Viewport = {
  themeColor: "hsl(39 33% 94%)",
};

export const metadata: Metadata = {
  title: "F3 Nation Auth",
  description: "Sign in to F3 Nation apps",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${inter.variable} font-sans antialiased`}>
        {children}
      </body>
    </html>
  );
}
