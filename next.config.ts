import { withSerwist } from "@serwist/turbopack";
import type { NextConfig } from "next";

const securityHeaders = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  // `pnpm dev` only: lets pages opened through a Cloudflare quick tunnel (sharing the local site)
  // reach the dev server's live-reload socket. Without it those pages never hydrate. No effect in production.
  allowedDevOrigins: ["*.trycloudflare.com"],
  // The dev badge needs inline styles, which our CSP blocks, so it showed as a bare box over the logo.
  devIndicators: false,
  // cacheComponents/PPR are off: the nonce-based CSP in src/proxy.ts needs every page rendered per request.
  experimental: {
    serverActions: { bodySizeLimit: "100kb" }, // files go straight to R2, never through actions
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  // The seller pages' old addresses (until 2026-10-27; the subscription page until selling became free, 2026-12-29),
  // still in sent emails and bookmarks.
  async redirects() {
    return [
      { source: "/seller", destination: "/seller/dashboard", permanent: false },
      { source: "/seller/apply", destination: "/seller/companyverification", permanent: false },
      { source: "/seller/subscription", destination: "/seller/dashboard", permanent: false },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default withSerwist(nextConfig); // keeps esbuild (which builds the service worker) out of the server bundle
