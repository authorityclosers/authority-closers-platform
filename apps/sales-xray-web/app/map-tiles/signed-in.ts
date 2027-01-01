/**
 * Who may ask for the map's streets: people who are signed in, each so many in
 * a while. The API says whose session it is; the answer stands for a minute, so
 * one look at a city asks once and not for each of its pieces.
 */
import { createHash } from "node:crypto";

import { serverGet } from "../server-get";
import { serverApiOrigin } from "../server-reads";

const WHO = "/v1/me/workspaces";
const STANDS_MS = 60_000;
const HOST = /^[a-z0-9.-]+(?::[0-9]+)?$/i;
/** Down to a street and back a few times: far more than anybody looks at. */
export const MOST = 900;
export const WITHIN_MS = 5 * 60_000;
const PEOPLE = 2_000;

type Session = { at: number; person: Promise<string | null> };
const sessions = new Map<string, Session>();
const counted = new Map<string, { from: number; pieces: number }>();

/** The oldest go first, so neither list grows with who asks. */
function put<T>(list: Map<string, T>, key: string, value: T) {
  list.delete(key);
  list.set(key, value);
  for (const oldest of list.keys()) {
    if (list.size <= PEOPLE) break;
    list.delete(oldest);
  }
}

async function ask(origin: string, cookie: string, host: string) {
  const answer = await serverGet(
    `${origin}${WHO}`,
    { accept: "application/json", cookie, host },
    AbortSignal.timeout(5_000),
  );
  if (answer.status === 401 || answer.status === 403) return null;
  if (answer.status !== 200) throw new Error(`session ${answer.status}`);
  const { person_id } = JSON.parse(answer.text) as { person_id?: unknown };
  return typeof person_id === "string" && person_id ? person_id : null;
}

/** The person's id; null: nobody is signed in. Throws when it can't be asked. */
export async function whoAsks(request: Request): Promise<string | null> {
  const origin = serverApiOrigin();
  if (!origin) {
    // The review pages of a development server have no API and no session.
    if (process.env.NODE_ENV === "development") return "review";
    throw new Error("no API to ask");
  }
  const cookie = request.headers.get("cookie");
  const host = request.headers.get("host") ?? "";
  if (!cookie || !HOST.test(host)) return null;
  const key = createHash("sha256").update(`${host}\n${cookie}`).digest("hex");
  const had = sessions.get(key);
  if (had && Date.now() - had.at < STANDS_MS) return had.person;
  const asked = { at: Date.now(), person: ask(origin, cookie, host) };
  put(sessions, key, asked);
  const forget = () => {
    if (sessions.get(key) === asked) sessions.delete(key);
  };
  try {
    const person = await asked.person;
    if (!person) forget(); // they may sign in the next moment
    return person;
  } catch (error) {
    forget();
    throw error;
  }
}

/** Seconds to wait, or 0: one more piece for this person. */
export function waits(person: string): number {
  const now = Date.now();
  const had = counted.get(person);
  if (!had || now - had.from >= WITHIN_MS) {
    put(counted, person, { from: now, pieces: 1 });
    return 0;
  }
  if (had.pieces >= MOST) return Math.ceil((had.from + WITHIN_MS - now) / 1000);
  had.pieces += 1;
  return 0;
}
