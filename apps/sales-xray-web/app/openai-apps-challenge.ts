/**
 * ChatGPT app directory domain verification: OpenAI's portal shows a token, and
 * https://<host>/.well-known/openai-apps-challenge must answer with it as plain text, on
 * the host the app's MCP address names (side notes, developer-platform-listings-20261024.md,
 * gap 3).
 *
 * The token is public by design (anyone can read it at that address), so it is
 * configuration, not a secret:
 * - MCP_CHALLENGE is mcp.salesxray.in's token (the listing of 26 Dec 2026). The edge sends
 *   this one address of that host here (edge-routes/production.caddy).
 * - PRODUCTION_CHALLENGE is the first listing's token. The app's own hosts answer with it.
 * - AC_OPENAI_APPS_CHALLENGE, when the web server has it, answers on the app's hosts (a dev
 *   or staging rehearsal of the portal's check). The MCP host always has its own token.
 * With neither, the address is a plain 404.
 */

/** The production domain's token from OpenAI's portal (27 Oct 2026). */
export const PRODUCTION_CHALLENGE =
  "n_uv0N5uDalm5S7pWaa_0a7TPI-ZIIBakradLS-xitM";
export const PRODUCTION_HOST = "app.salesxray.in";

/** The MCP host's token from OpenAI's portal (26 Dec 2026). */
export const MCP_CHALLENGE = "B8NMlB-G3vHT2PlPdAC2Ero9IOR4n-0RwWzRx4SdsbU";
export const MCP_HOST = "mcp.salesxray.in";

// What a portal token looks like: one printable word, no spaces or markup.
const TOKEN = /^[A-Za-z0-9._~+/=-]{8,512}$/;

/** Whether the request reached the MCP host: it has no pages, only this address. */
export function onMcpHost(headers: Headers): boolean {
  const raw =
    headers.get("x-forwarded-host")?.split(",")[0]?.trim() ??
    headers.get("host") ??
    "";
  return raw.toLowerCase() === MCP_HOST;
}

/** The token this host should answer with, or null for a 404. ``host`` is the bare
 * host the request reached (publicOrigin has already kept other sites out). */
export function challengeToken(
  host: string,
  configured: string | undefined,
): string | null {
  if (host === MCP_HOST) return MCP_CHALLENGE;
  const fromConfig = configured?.trim() ?? "";
  if (TOKEN.test(fromConfig)) return fromConfig;
  if (
    (host === PRODUCTION_HOST || host === "salesxray.authorityclosers.com") &&
    TOKEN.test(PRODUCTION_CHALLENGE)
  )
    return PRODUCTION_CHALLENGE;
  return null;
}

export function challengeAnswer(token: string) {
  return new Response(token, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
