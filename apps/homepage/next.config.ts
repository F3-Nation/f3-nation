import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  output: "export",
  transpilePackages: ["@acme/observability"],
  trailingSlash: true,
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
