import type { NextConfig } from "next";

// Static export: the dashboard is plain HTML/JS with no server and no secrets, so it can be hosted
// anywhere (Vercel, GitHub Pages). NEXT_PUBLIC_BASE_PATH supports hosting under a sub-path.
const config: NextConfig = {
  output: "export",
  basePath: process.env.NEXT_PUBLIC_BASE_PATH || undefined,
  images: { unoptimized: true },
  reactStrictMode: true,
};

export default config;
