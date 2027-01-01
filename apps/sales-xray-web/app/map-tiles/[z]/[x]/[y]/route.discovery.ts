/**
 * The map's streets, passed on from OpenFreeMap (free, no key, commercial use
 * allowed; the credit stands on the map). They pass through here so that a
 * person's address and what they look at never reach the tile host, and so the
 * page asks nobody but its own site. Only a tile's three numbers go out.
 * For people who are signed in (signed-in.ts); their own browser keeps a tile,
 * no cache on the way does.
 */
import { waits, whoAsks } from "../../../signed-in";

const HOST = "https://tiles.openfreemap.org";
const INDEX = `${HOST}/planet`;
/** What the map asks for (map-style.ts): nothing further out, nothing closer. */
const WIDEST = 6;
const DEEPEST = 14;
const KEPT_MS = 6 * 3_600_000;
const DAY = 86_400;

/** The tiles asked for last, up to this many bytes: a city is looked at by many. */
const HELD_BYTES = 16_000_000;
const held = new Map<string, ArrayBuffer>();
let heldBytes = 0;
function hold(address: string, tile: ArrayBuffer) {
  if (tile.byteLength > HELD_BYTES / 8 || held.has(address)) return;
  held.set(address, tile);
  heldBytes += tile.byteLength;
  for (const [oldest, bytes] of held) {
    if (heldBytes <= HELD_BYTES) break;
    held.delete(oldest);
    heldBytes -= bytes.byteLength;
  }
}

let known: { template: string; at: number } | null = null;
let asking: Promise<string> | null = null;

/** This week's tiles: their address changes as the map of the world is rebuilt. */
async function template(): Promise<string> {
  if (known && Date.now() - known.at < KEPT_MS) return known.template;
  asking ??= (async () => {
    const answer = await fetch(INDEX, {
      cache: "no-store",
      signal: AbortSignal.timeout(6_000),
    });
    if (!answer.ok) throw new Error(`index ${answer.status}`);
    const { tiles } = (await answer.json()) as { tiles?: unknown };
    const first = Array.isArray(tiles) ? String(tiles[0]) : "";
    if (!first.startsWith(`${HOST}/planet/`) || !first.includes("{z}/{x}/{y}"))
      throw new Error("index not as expected");
    known = { template: first, at: Date.now() };
    return first;
  })().finally(() => {
    asking = null;
  });
  try {
    return await asking;
  } catch (error) {
    if (known) return known.template; // yesterday's tiles still stand
    throw error;
  }
}

const whole = (text: string) => (/^\d{1,5}$/.test(text) ? Number(text) : -1);
const none = (status: number, more: Record<string, string> = {}) =>
  new Response(null, {
    status,
    headers: { "Cache-Control": "private, no-store", ...more },
  });

const tileOf = (bytes: ArrayBuffer) =>
  new Response(bytes, {
    headers: {
      "Content-Type": "application/x-protobuf",
      "Cache-Control": `private, max-age=${DAY}, stale-while-revalidate=${7 * DAY}`,
      "X-Content-Type-Options": "nosniff",
    },
  });

export async function GET(
  request: Request,
  context: { params: Promise<{ z: string; x: string; y: string }> },
): Promise<Response> {
  // For this site's own pages: a browser says where a request comes from.
  const from = request.headers.get("sec-fetch-site");
  if (from && from !== "same-origin") return none(403);
  const said = await context.params;
  const [z, x, y] = [whole(said.z), whole(said.x), whole(said.y)];
  if (z < WIDEST || z > DEEPEST || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z)
    return none(404);
  try {
    const person = await whoAsks(request);
    if (!person) return none(401);
    const wait = waits(person);
    if (wait) return none(429, { "Retry-After": String(wait) });
    const address = (await template())
      .replace("{z}", String(z))
      .replace("{x}", String(x))
      .replace("{y}", String(y));
    const had = held.get(address);
    if (had) return tileOf(had);
    const tile = await fetch(address, {
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
    if (tile.status === 204 || tile.status === 404) return none(204);
    if (!tile.ok) return none(502);
    const bytes = await tile.arrayBuffer();
    hold(address, bytes);
    return tileOf(bytes);
  } catch {
    return none(503);
  }
}
