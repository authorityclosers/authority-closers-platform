import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

/**
 * A link to an address without a page ends on "This page isn't here", and one
 * to an address that moved takes a detour through the server, which the phone
 * app does not have: there it ends on the wrong page. On 23 Dec 2026 four
 * "Analyse a call" buttons and "Invite a seller" were like that. Every address
 * a link in the app names must be a page of today.
 */
const APP = join(dirname(fileURLToPath(import.meta.url)), "..");
const FILES = join(APP, "../public");

/** Sent on by the server alone (next.config.ts). */
const MOVED = [
  /^\/(calls|analysis|download)$/,
  /^\/(signup|register|start|trial|join)$/,
  /^\/organisation\?(.*&)?tab=(members|integrations)(&|$)/,
];
/** Sign-in goes back to `next`; it knows no other word for it. */
const FORGETS = /^\/login\?(?!next=|intent=)/;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory())
      return name === "review-fixture" ? [] : files(path);
    return /\.tsx?$/.test(name) && !/\.(test|dev)\.tsx?$/.test(name)
      ? [path]
      : [];
  });
}

/** Read only where no address ends with a slash: pages and answers the server
 *  alone gives, and two readings of the same window. */
const EXACT = [
  "account-auth-client.ts",
  "account-auth.tsx",
  "calls/call-rows.tsx",
  "connect/reflex/page.tsx",
  "feedback/feedback-prompt.tsx",
  "organisation/people/person-preview.tsx",
  "organisation/review/preview.tsx",
  "organisation/setup/stages.tsx",
  "server-reads.ts",
  "shell/kept-tabs.tsx",
  "shell/offline-watch.tsx",
  "shell/screen-transition.ts",
  "shell/shell-worker.tsx",
  "updates/calm.ts",
];
const COMPARED =
  /\.pathname\s*[!=]==|[!=]==\s*(?:\w+\.)*location\.pathname\b|\[[^\]]*\]\.includes\(\s*pathname\s*\)/;

/** `[callId]` stands for one part of an address, `[...rest]` for any. */
const asPattern = (path: string) =>
  new RegExp(
    `^/${path
      .split(sep)
      .slice(0, -1)
      .filter((part) => !/^\(.*\)$/.test(part))
      .map((part) =>
        part.startsWith("[...") || part.startsWith("[[...")
          ? ".+"
          : part.startsWith("[")
            ? "[^/]+"
            : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      )
      .join("/")}$`,
  );

/** What a link or a move to another page names. */
const NAMED =
  /(?:\bhref\s*(?:=\s*\{?|:|\?\?=?)\s*(?:[^"'`\n;,(){}]*\?\s*)?|\.(?:push|replace|prefetch)\(\s*|\bleaveTo\(\s*)["'`](\/[^/"'`\s][^"'`\s]*|\/)["'`]/g;

it("links only to pages that are there, by their own address", () => {
  const all = files(APP);
  const pages = all
    .map((path) => relative(APP, path))
    .filter((path) => /(^|[\\/])(page|route)\.tsx?$/.test(path))
    .map(asPattern);
  const named: { address: string; where: string }[] = [];
  for (const path of all) {
    const text = readFileSync(path, "utf8");
    for (const match of text.matchAll(NAMED))
      named.push({
        address: match[1],
        where: `${relative(APP, path).split(sep).join("/")}:${
          text.slice(0, match.index).split("\n").length
        }`,
      });
  }
  expect(pages.length).toBeGreaterThan(60);
  expect(named.length).toBeGreaterThan(200);
  const lost = named.filter(({ address }) => {
    // The server's own answers, and the review pages' own server.
    if (/^\/(v1|__review)\//.test(address)) return false;
    const path = address
      .replace(/\$\{[^}]*\}/g, "x")
      .replace(/[?#].*$/, "")
      .replace(/(.)\/$/, "$1");
    return !pages.some((page) => page.test(path)) && !existsSync(FILES + path);
  });
  const moved = named.filter(({ address }) =>
    [...MOVED, FORGETS].some((old) => old.test(address)),
  );
  const say = (list: typeof named) =>
    list.map(({ address, where }) => `${where} ${address}`);
  expect(say(lost)).toEqual([]);
  expect(say(moved)).toEqual([]);
}, 30_000);

/**
 * The phone app's own copy of the pages ends every address with a slash: a
 * lead on Home links to "/leads/?lead=…" there. What asked for "/leads" exactly
 * worked on the website only (23 Dec 2026).
 */
it("compares a page's address without its end slash", () => {
  const exact = files(APP)
    .filter((path) => COMPARED.test(readFileSync(path, "utf8")))
    .map((path) => relative(APP, path).split(sep).join("/"));
  expect(exact.sort()).toEqual(EXACT);
});
