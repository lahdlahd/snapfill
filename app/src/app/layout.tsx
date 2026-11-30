import "@fontsource-variable/archivo/wdth.css";
import "./globals.css";
import type { Metadata, Viewport } from "next";
import { Providers } from "@/components/Providers";

export const metadata: Metadata = {
  title: "SNAPFILL: cross-chain orders settled in seconds",
  description:
    "Open a cross-chain order on Base Sepolia and watch Reactive Network repay the solver seconds after it fills on Unichain Sepolia.",
};

export const viewport: Viewport = { themeColor: "#F3F5F7" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
