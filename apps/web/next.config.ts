import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];

const includePlayground = process.env.VERCEL_ENV === "preview" ||
  (!process.env.VERCEL_ENV && (process.env.NODE_ENV === "development" || process.env.E2E_PLAYGROUND === "true"));

const nextConfig: NextConfig = {
  env: { NEXT_PUBLIC_INCLUDE_PLAYGROUND: String(includePlayground) },
  pageExtensions: [...(includePlayground ? ["preview.tsx"] : []), "tsx", "ts", "jsx", "js"],
  allowedDevOrigins: ["127.0.0.1"],
  experimental: {
    // Keep Next.js' default same-origin Server Action CSRF check; add no cross-origin bypass.
    serverActions: { bodySizeLimit: "64kb" },
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      {
        source: "/sw.js",
        headers: [{
          key: "Content-Security-Policy",
          value: "default-src 'none'; script-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
        }],
      },
    ];
  },
};

export default nextConfig;
