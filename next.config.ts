import type { NextConfig } from "next";
import path from "path";

const isProduction = process.env.NODE_ENV === "production";

function hostOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

const uploadsBucket = process.env.AWS_S3_BUCKET || process.env.UPLOADS_BUCKET || "";
const uploadsRegion = process.env.AWS_S3_REGION || process.env.AWS_REGION || "ap-southeast-2";
const uploadsCdnHosts = [
  "cdn.startlineau.com",
  hostOf(process.env.NEXT_PUBLIC_CDN_URL),
  hostOf(process.env.CDN_URL),
].filter((host, index, all): host is string => Boolean(host) && all.indexOf(host) === index);

const bucketHosts = uploadsBucket
  ? [`${uploadsBucket}.s3.${uploadsRegion}.amazonaws.com`, `${uploadsBucket}.s3.amazonaws.com`]
  : [];

const nextConfig: NextConfig = {
  ...(process.env.CI || process.env.PLAYWRIGHT ? { devIndicators: { buildActivity: false } } : {}),
  serverExternalPackages: ["pg", "exceljs", "@react-pdf/renderer"],
  transpilePackages: ["maplibre-gl"],
  outputFileTracingRoot: path.join(__dirname),
  output: "standalone",
  poweredByHeader: false,
  outputFileTracingIncludes: {
    "/*": ["./node_modules/.pnpm/pdfkit@*/node_modules/pdfkit/js/**/*"],
  },
  turbopack: {
    root: path.join(__dirname),
  },

  env: {
    PUBLIC_SITE_MODE: process.env.PUBLIC_SITE_MODE ?? "waitlist",
  },

  images: {
    remotePatterns: [
      { protocol: "https", hostname: "images.unsplash.com" },
      ...uploadsCdnHosts.map((hostname) => ({ protocol: "https" as const, hostname, pathname: "/uploads/**" })),
      ...(bucketHosts.length > 0
        ? bucketHosts.map((hostname) => ({ protocol: "https" as const, hostname, pathname: "/uploads/**" }))
        : [
            { protocol: "https" as const, hostname: "*.cloudfront.net", pathname: "/uploads/**" },
            { protocol: "https" as const, hostname: "*.s3.ap-southeast-2.amazonaws.com", pathname: "/uploads/**" },
          ]),
      ...(isProduction ? [] : [{ protocol: "http" as const, hostname: "localhost", port: "3000", pathname: "/uploads/**" }]),
    ],
  },

  async headers() {
    const scriptSrc =
      isProduction
        ? "'self' 'unsafe-inline' https://js.stripe.com https://api.mapbox.com https://challenges.cloudflare.com"
        : "'self' 'unsafe-inline' 'unsafe-eval' https://js.stripe.com https://api.mapbox.com https://challenges.cloudflare.com";

    const cognitoDomain = process.env.NEXT_PUBLIC_COGNITO_DOMAIN;
    const cognitoConnectSrc = [
      "https://*.auth.ap-southeast-2.amazoncognito.com",
      ...(cognitoDomain ? [`https://${cognitoDomain}`] : []),
    ].join(" ");
    const uploadConnectSrc = bucketHosts.length > 0
      ? bucketHosts.map((host) => `https://${host}`).join(" ")
      : "https://*.s3.ap-southeast-2.amazonaws.com https://*.s3.amazonaws.com";
    const extraConnectSrc = isProduction ? "capacitor://" : "capacitor:// http://localhost";

    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(self), geolocation=(self), microphone=(), payment=(self \"https://js.stripe.com\")" },
          ...(isProduction
            ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]
            : []),
          {
            key: "Content-Security-Policy",
            value: [
              "default-src 'self'",
              "object-src 'none'",
              "base-uri 'self'",
              "form-action 'self'",
              "frame-ancestors 'none'",
              "frame-src 'self' https://js.stripe.com https://hooks.stripe.com https://challenges.cloudflare.com",
              `script-src ${scriptSrc}`,
              "connect-src 'self' https://js.stripe.com https://api.mapbox.com https://events.mapbox.com https://*.tiles.mapbox.com https://challenges.cloudflare.com https://cognito-idp.ap-southeast-2.amazonaws.com " + cognitoConnectSrc + " " + uploadConnectSrc + " " + extraConnectSrc,
              "img-src 'self' data: blob: https://*.tiles.mapbox.com https://api.mapbox.com https:",
              "worker-src blob: 'self'",
              "style-src 'self' 'unsafe-inline' https://api.mapbox.com",
              "font-src 'self' data: https://api.mapbox.com",
            ].join("; "),
          },
        ],
      },
    ];
  },
};

export default nextConfig;
