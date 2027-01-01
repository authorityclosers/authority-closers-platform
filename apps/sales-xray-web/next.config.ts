import type { NextConfig } from "next";
import path from "node:path";

// Deployment supplies an exact internal AC API origin. Never accept a browser
// destination, cookies, credentials or arbitrary URL from a query parameter.
const configured = process.env.AC_CONVERSATION_API_ORIGIN;
const staticPreview = process.env.AC_SALES_XRAY_STATIC_PREVIEW === "1";
// The speed check's build only (wb-ci --speed): app/perf-fixture/**/page.perf.tsx serves the review fixtures'
// fictional screens in production mode. Every other build, deployments included, leaves those files out.
const perfFixtures = process.env.AC_SALES_XRAY_PERF_FIXTURES === "1";
const reviewRequested =
  process.env.NODE_ENV === "development" &&
  process.env.AC_SALES_XRAY_REVIEW === "1";
let apiOrigin: string | undefined;
if (configured) {
  const url = new URL(configured);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error(
      "AC_CONVERSATION_API_ORIGIN must be an exact credential-free origin.",
    );
  apiOrigin = url.origin;
}
// Development-only: extra hostnames allowed to load dev assets and live reload
// (for example a Cloudflare-Access-protected dev address). Unset in deployments.
const devAllowedOrigins = (process.env.AC_SALES_XRAY_DEV_ALLOWED_ORIGINS ?? "")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);
/** The website line's caching: five minutes fresh, then used for up to a day while asked again (or while we're down). */
export const SCRIPT_CACHE =
  "public, max-age=300, stale-while-revalidate=86400, stale-if-error=86400";
/** Route and page file extensions; "discovery.ts" only outside the static preview, "perf.tsx" only for the speed check. */
export function pageExtensions(preview: boolean, perf = false): string[] {
  const base = ["tsx", "ts", "jsx", "js"];
  return [
    ...base,
    ...(preview ? [] : ["discovery.ts"]),
    ...(perf ? ["perf.tsx"] : []),
  ];
}
const config: NextConfig = {
  ...(devAllowedOrigins.length ? { allowedDevOrigins: devAllowedOrigins } : {}),
  output: staticPreview ? "export" : "standalone",
  // The OAuth/MCP discovery handlers (app/.well-known/**/route.discovery.ts) read the request
  // host, so they cannot be static: the static preview leaves them out, every real build keeps them.
  pageExtensions: pageExtensions(staticPreview, perfFixtures),
  ...(staticPreview ? { trailingSlash: true } : {}),
  outputFileTracingRoot: path.join(__dirname, "../.."),
  reactStrictMode: true,
  // The build's commit (the image's AC_RELEASE_ID), so telemetry can say which
  // web build an event ran on (telemetry.ts releaseLabel). Not a secret.
  env: { NEXT_PUBLIC_AC_RELEASE_ID: process.env.AC_RELEASE_ID ?? "" },
  experimental: {
    // A screen opened once opens again without a trip to the server: a page
    // moved to inside the app carries its code and layout only, never data
    // (server-reads.ts), and reads its own data as it opens.
    staleTimes: { dynamic: 3600, static: 3600 },
    // Each route downloads close to only the CSS it imports. The default merge
    // put every page's styles (Calls, Coaching, reports, sign-in…) in front of
    // the first paint of Leads: 1.18 MB of CSS on a phone's cold start (owner
    // bug #67, 29 Oct 2026).
    cssChunking: "graph",
  },
  devIndicators: false,
  poweredByHeader: false,
  transpilePackages: ["@ac/ui", "@ac/sales-xray-client"],
  logging: false,
  // Both development bundlers use the same opt-in review port. Production
  // retains the ordinary no-op port regardless of the review environment flag.
  turbopack: reviewRequested
    ? {
        resolveAlias: {
          "./processing-review-port": "./app/processing-review-port.dev.ts",
        },
      }
    : {},
  webpack(config, { dev }) {
    // This environment-selected alias is not a source-file change. Give the
    // persistent cache an explicit mode key when switching launchers.
    if (config.cache && typeof config.cache === "object") {
      config.cache.version = `${config.cache.version ?? ""}:sales-xray-review-${dev && reviewRequested}`;
    }
    if (dev && reviewRequested) {
      config.resolve.alias["./processing-review-port$"] = path.join(
        __dirname,
        "app/processing-review-port.dev.ts",
      );
    }
    return config;
  },
  ...(!staticPreview
    ? {
        async rewrites() {
          return apiOrigin && !reviewRequested
            ? [
                {
                  source: "/v1/conversation/:path*",
                  destination: `${apiOrigin}/v1/conversation/:path*`,
                },
                // The standalone document uses the same canonical identity
                // endpoints as the hosted reverse proxy. Keep this list exact;
                // the browser cannot choose an upstream or forward arbitrary APIs.
                ...[
                  "/v1/me/workspaces",
                  "/v1/me/account-deletion",
                  "/v1/me",
                  "/v1/organisation",
                  "/v1/me/company-access",
                  "/v1/organisation/company-logins",
                  "/v1/organisation/members",
                  "/v1/organisation/invites",
                  "/v1/organisation/invites/:id/accept",
                  "/v1/me/sales-xray-workspaces",
                  "/v1/me/plan",
                  "/v1/me/usage",
                  "/v1/context",
                  "/v1/auth/password/login",
                  "/v1/auth/email-code/config",
                  "/v1/auth/email-code/request",
                  "/v1/auth/email-code/verify",
                  "/v1/auth/logout",
                  "/v1/auth/google/start",
                  "/v1/auth/google/callback",
                  "/v1/auth/google/completion",
                  "/v1/me/sales-xray-profile",
                  "/v1/me/sales-xray-profile/write-eligibility",
                  "/v1/updates",
                  "/v1/updates/seen",
                  "/v1/notifications",
                  "/v1/notifications/read",
                ].map((source) => ({
                  source,
                  destination: `${apiOrigin}${source}`,
                })),
              ]
            : [];
        },
        async redirects() {
          // Preview and review links keep their own query routes.
          const review = [
            { type: "query" as const, key: "sx-fixture" },
            { type: "query" as const, key: "sx-review-local" },
          ];
          return [
            // Next preserves incoming query parameters, including attribution.
            ...["signup", "register", "start", "trial", "join"].map(
              (entry) => ({
                source: `/${entry}`,
                destination: "/login?intent=signup",
                permanent: true,
              }),
            ),
            { source: "/download", destination: "/apps", permanent: true },
            // A few buttons named this until 23 Dec 2026.
            {
              source: "/new-analysis",
              destination: "/analysis/new",
              permanent: false,
            },
            {
              source: "/calls",
              destination: "/analysis/calls",
              permanent: false,
            },
            {
              source: "/analysis",
              destination: "/analysis/calls",
              permanent: false,
            },
            // The organisation's settings live in Settings (owner, 20 Oct);
            // its overview stays at /organisation.
            // Not Company: since 23 Oct it lives in the hub, and
            // /settings/organisation sends it back there (settings-sections.ts),
            // so a redirect here left the page loading for ever (bug sweep N3).
            ...(
              [
                ["members", "/settings/team"],
                ["integrations", "/settings/developers"],
              ] as const
            ).map(([tab, destination]) => ({
              source: "/organisation",
              has: [{ type: "query" as const, key: "tab", value: tab }],
              destination,
              permanent: false,
            })),
            {
              source: "/",
              has: [
                {
                  type: "query" as const,
                  key: "call",
                  value: "(?<call>[0-9a-fA-F-]{36})",
                },
              ],
              missing: review,
              destination: "/analysis/calls/:call",
              permanent: false,
            },
            {
              source: "/",
              has: [{ type: "query" as const, key: "new", value: "1" }],
              missing: review,
              destination: "/analysis/new",
              permanent: false,
            },
            // The app home is the dashboard; guests can still start an
            // analysis from its signed-out view.
            {
              source: "/",
              missing: [
                ...review,
                { type: "query" as const, key: "call" },
                { type: "query" as const, key: "new" },
              ],
              destination: "/dashboard",
              permanent: false,
            },
          ];
        },
        async headers() {
          return [
            {
              // Content-hashed build files keep Next's immutable caching, so the
              // browser and Cloudflare serve them without asking the server
              // again (AUT-1342). Pages, data and documents stay no-store, and
              // private: a page rendered on the server carries one person's
              // data, so no edge or proxy may keep it (29 Oct 2026). The
              // website line has its own rule below.
              source: "/:path((?!_next/static/|sx\\.js/?$).*)",
              headers: [
                { key: "Referrer-Policy", value: "no-referrer" },
                { key: "X-Content-Type-Options", value: "nosniff" },
                { key: "X-Frame-Options", value: "DENY" },
                {
                  key: "Permissions-Policy",
                  // The bug reporter's voice note records here (owner, 23 Oct 2026).
                  value: "camera=(), microphone=(self), geolocation=()",
                },
                { key: "Cache-Control", value: "private, no-store" },
              ],
            },
            {
              // The website line runs on customers' own sites on every page
              // view: browsers and Cloudflare keep it five minutes, then use it
              // while they ask again (its ETag makes that a 304). It holds no
              // key and no one's data; the key is checked at hello (30 Oct 2026).
              source: "/sx.js",
              headers: [
                { key: "X-Content-Type-Options", value: "nosniff" },
                { key: "Cache-Control", value: SCRIPT_CACHE },
              ],
            },
          ];
        },
      }
    : {}),
};
export default config;
