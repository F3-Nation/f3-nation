import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";

import "~/app/globals.css";
import { Providers } from "./providers";

const inter = Inter({ subsets: ["latin"], variable: "--font-geist-sans" });

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "hsl(39 33% 94%)" },
    { media: "(prefers-color-scheme: dark)", color: "hsl(225 26% 5%)" },
  ],
};

export const metadata: Metadata = {
  title: "F3 Nation Auth",
  description: "F3 Nation Authentication Server",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${inter.variable} font-sans antialiased`}>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
