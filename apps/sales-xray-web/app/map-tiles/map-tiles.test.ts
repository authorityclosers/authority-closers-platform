// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const INDEX = "https://tiles.openfreemap.org/planet";
const TILES = `${INDEX}/20260101_pt/{z}/{x}/{y}.pbf`;
const API = "http://api.example:8000";
const COOKIE = "session=fictional";
const session = vi.hoisted(() => ({
  get: vi.fn(),
}));
vi.mock("../server-get", () => ({ serverGet: session.get }));
const signedIn = (person: string | null) =>
  session.get.mockImplementation(async () => ({
    status: person ? 200 : 401,
    contentType: "application/json",
    text: JSON.stringify(person ? { person_id: person } : {}),
  }));
const asked: string[] = [];
let index: () => Response;
let tile: () => Response;

beforeEach(() => {
  asked.length = 0;
  index = () => Response.json({ tiles: [TILES] });
  tile = () => new Response(new Uint8Array([1, 2, 3]));
  vi.resetModules();
  vi.stubEnv("AC_CONVERSATION_API_ORIGIN", API);
  session.get.mockReset();
  signedIn("person-1");
  vi.stubGlobal("fetch", async (address: string) => {
    asked.push(address);
    return address === INDEX ? index() : tile();
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function get(at: string, more: Record<string, string> = {}) {
  const headers = { cookie: COOKIE, host: "site.example", ...more };
  const { GET } = await import("./[z]/[x]/[y]/route.discovery");
  const [z, x, y] = at.split("/");
  return GET(new Request(`https://site.example/map-tiles/${at}`, { headers }), {
    params: Promise.resolve({ z, x, y }),
  });
}

it("passes a tile on, kept a day by their own browser, and asks for it once", async () => {
  const answer = await get("11/1443/916", { "sec-fetch-site": "same-origin" });
  expect(answer.status).toBe(200);
  expect(answer.headers.get("Cache-Control")).toMatch(
    /^private, max-age=86400\b/,
  );
  expect(new Uint8Array(await answer.arrayBuffer())).toEqual(
    new Uint8Array([1, 2, 3]),
  );
  expect((await get("11/1443/916")).status).toBe(200);
  expect(asked).toEqual([INDEX, `${INDEX}/20260101_pt/11/1443/916.pbf`]);
});

it.each([
  "15/0/0",
  "5/0/0",
  "6/64/0",
  "6/0/64",
  "-1/0/0",
  "a/0/0",
  "6/1.5/0",
  "6/%2e/0",
])("asks nobody for %s", async (at) => {
  expect((await get(at)).status).toBe(404);
  expect(asked).toEqual([]);
  expect(session.get).not.toHaveBeenCalled();
});

it("is for this site's own pages", async () => {
  const answer = await get("6/1/1", { "sec-fetch-site": "cross-site" });
  expect(answer.status).toBe(403);
  expect(asked).toEqual([]);
});

it("follows no other address than the host's own", async () => {
  index = () => Response.json({ tiles: ["https://else.example/{z}/{x}/{y}"] });
  expect((await get("6/1/1")).status).toBe(503);
  expect(asked).toEqual([INDEX]);
});

it("says so when the streets cannot be had, and keeps no such answer", async () => {
  tile = () => new Response(null, { status: 500 });
  const answer = await get("6/1/1");
  expect(answer.status).toBe(502);
  expect(answer.headers.get("Cache-Control")).toBe("private, no-store");
  tile = () => new Response(null, { status: 404 });
  expect((await get("6/1/2")).status).toBe(204);
});

it("is for people who are signed in", async () => {
  signedIn(null);
  const answer = await get("9/362/229");
  expect(answer.status).toBe(401);
  expect(answer.headers.get("Cache-Control")).toBe("private, no-store");
  // Without any cookie not even the API is asked.
  session.get.mockClear();
  expect((await get("9/362/229", { cookie: "" })).status).toBe(401);
  expect(session.get).not.toHaveBeenCalled();
  expect(asked).toEqual([]);
  // Signed in the next moment, they have their streets.
  signedIn("person-1");
  expect((await get("9/362/229")).status).toBe(200);
  expect(session.get).toHaveBeenLastCalledWith(
    `${API}/v1/me/workspaces`,
    { accept: "application/json", cookie: COOKIE, host: "site.example" },
    expect.any(AbortSignal),
  );
});

it("asks once for a screen full of pieces, and again after a minute", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const screen = () =>
    Promise.all([1, 2, 3, 4].map((x) => get(`9/36${x}/229`)));
  expect((await screen()).map((one) => one.status)).toEqual(Array(4).fill(200));
  await screen();
  expect(session.get).toHaveBeenCalledOnce();
  vi.setSystemTime(Date.now() + 61_000);
  signedIn(null); // signed out meanwhile
  expect((await get("9/361/229")).status).toBe(401);
});

it("sends nothing while nobody can say who asks", async () => {
  session.get.mockRejectedValue(new Error("no answer"));
  expect((await get("9/362/229")).status).toBe(503);
  session.get.mockResolvedValue({ status: 502, contentType: null, text: "" });
  expect((await get("9/362/229")).status).toBe(503);
  vi.stubEnv("AC_CONVERSATION_API_ORIGIN", "");
  expect((await get("9/362/229")).status).toBe(503);
  expect(asked).toEqual([]);
});

it("gives each person so many in five minutes", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { MOST, WITHIN_MS } = await import("./signed-in");
  for (let turn = 0; turn < MOST; turn += 1)
    expect((await get("9/362/229")).status).toBe(200);
  const answer = await get("9/362/229");
  expect(answer.status).toBe(429);
  expect(Number(answer.headers.get("Retry-After"))).toBe(WITHIN_MS / 1000);
  // Another browser of the same person shares it; a colleague has their own.
  const other = { cookie: "session=second" };
  expect((await get("9/362/229", other)).status).toBe(429);
  signedIn("person-2");
  const colleague = { cookie: "session=colleague" };
  expect((await get("9/362/229", colleague)).status).toBe(200);
  vi.setSystemTime(Date.now() + WITHIN_MS);
  signedIn("person-1");
  expect((await get("9/362/229")).status).toBe(200);
});
