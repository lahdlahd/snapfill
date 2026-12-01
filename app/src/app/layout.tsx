import "@fontsource-variable/archivo/wdth.css";
import "./globals.css";
import type { Metadata, Viewport } from "next";
import { Providers } from "@/components/Providers";

export const metadata: Metadata = {
  title: "SNAPFILL: solver repayments in seconds, through Reactive",
  description:
    "SNAPFILL detects and verifies fills across chains, then uses Reactive Network to trigger solver repayments in seconds.",
};

export const viewport: Viewport = { themeColor: "#101512" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
