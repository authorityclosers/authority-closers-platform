#!/usr/bin/env node
/**
 * Adds the one Sales XRay line to the website in this folder.
 *
 *   npx --yes https://app.salesxray.in/developers/connect-website.tgz sxw_...
 *
 * It finds the one file every page comes from, shows the change, asks, and writes that file
 * only. It installs nothing, sends nothing and keeps nothing. Options: --yes writes without
 * asking, --dry shows and stops, --file <path> names the file, --src <address> another
 * Sales XRay address.
 */
import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

const SCRIPT = "https://app.salesxray.in/sx.js";
const KEY = /^sxw_[A-Za-z0-9_-]{20,64}$/;
const OURS =
  /<script\b[^>]{0,400}?\bsrc=["'][^"'\s]{1,200}\/sx\.js["'][^>]{0,400}?(?:\/>|>\s{0,20}<\/script>)/i;

// Where each kind of site keeps its one shared page, the surest first.
const JSX = [
  "app/layout.tsx",
  "app/layout.jsx",
  "app/layout.js",
  "src/app/layout.tsx",
  "src/app/layout.jsx",
  "src/app/layout.js",
  "pages/_document.tsx",
  "pages/_document.jsx",
  "pages/_document.js",
  "src/pages/_document.tsx",
  "src/pages/_document.jsx",
  "src/pages/_document.js",
  "app/root.tsx",
  "app/root.jsx",
];
const HTML = [
  "src/app.html",
  "src/layouts/Layout.astro",
  "src/layouts/BaseLayout.astro",
  "_includes/head.html",
  "layouts/partials/head.html",
  "index.html",
  "public/index.html",
  "src/index.html",
];

const isJsx = (file) => /\.(tsx|jsx|js|mjs)$/.test(file);

export function lineFor(file, key, src = SCRIPT) {
  return isJsx(file)
    ? `<script src="${src}" data-key="${key}" async />`
    : `<script src="${src}" data-key="${key}" async></script>`;
}

export function findFile(folder) {
  return [...JSX, ...HTML].find((file) => existsSync(join(folder, file)));
}

/** An older line with this key: what the site's owner set on it (data-consent, data-forms)
 *  stays. */
function renewed(old, line, key, src) {
  const kept = /(?<![\w-])data-key=(["'])[^"']*\1/;
  if (!kept.test(old)) return line;
  return old
    .replace(kept, () => `data-key="${key}"`)
    .replace(/(?<![\w-])src=(["'])[^"']*\1/, () => `src="${src}"`);
}

/** The file with the line in it: replaced where one is, else before </head> or </body>. */
export function withLine(text, file, key, src = SCRIPT) {
  const line = lineFor(file, key, src);
  if (OURS.test(text))
    return text.replace(OURS, (old) => renewed(old, line, key, src));
  // A layout often has no <head> of its own: React lifts an async script there by itself.
  const ends = isJsx(file)
    ? ["</body>", "</head>", "</Head>"]
    : ["</head>", "</body>"];
  for (const end of ends) {
    const at = text.lastIndexOf(end);
    if (at < 0) continue;
    const start = text.lastIndexOf("\n", at) + 1;
    const indent = text.slice(start, at);
    if (/^[ \t]*$/.test(indent))
      return `${text.slice(0, start)}${indent}  ${line}\n${text.slice(start)}`;
    return `${text.slice(0, at)}${line}${text.slice(at)}`;
  }
  return null;
}

/** A file inside this folder, and a real one: never a link that leads elsewhere. */
export function inside(folder, file) {
  const path = isAbsolute(file) ? file : resolve(folder, file);
  if (!existsSync(path) || !lstatSync(path).isFile()) return null;
  const from = relative(realpathSync(folder), realpathSync(path));
  return from && !from.startsWith(`..${sep}`) && !isAbsolute(from)
    ? path
    : null;
}

export async function main(args, { folder, ask, say }) {
  const option = (name) => {
    const at = args.indexOf(name);
    return at < 0 ? undefined : args[at + 1];
  };
  const key = args.find((arg) => arg.startsWith("sxw_"));
  if (!key || !KEY.test(key)) {
    say(
      "Give your website key: copy the whole command from Sales XRay, Add website.",
    );
    return 1;
  }
  const src = option("--src") ?? SCRIPT;
  if (!/^https:\/\/[a-z0-9.-]+\/sx\.js$/.test(src)) {
    say("--src must be an https address that ends in /sx.js.");
    return 1;
  }
  const named = option("--file") ?? findFile(folder);
  const path = named ? inside(folder, named) : null;
  if (!path) {
    say("No shared page found here. Run this in your site's folder, or add");
    say(
      "--file <the page or layout every page uses>. The line to paste yourself:",
    );
    say(`\n  ${lineFor("index.html", key, src)}\n`);
    return 1;
  }
  const text = readFileSync(path, "utf8");
  const next = withLine(text, named, key, src);
  if (next === null) {
    say(
      `${named} has no </head> or </body>. Paste this where its <head> is made:`,
    );
    say(`\n  ${lineFor(named, key, src)}\n`);
    return 1;
  }
  if (next === text) {
    say(`${named} already has this line. Nothing to change.`);
    return 0;
  }
  say(`${OURS.test(text) ? "Replace the line" : "Add one line"} in ${named}:`);
  say(`\n  ${next.match(OURS)?.[0] ?? lineFor(named, key, src)}\n`);
  if (args.includes("--dry")) return 0;
  if (!args.includes("--yes")) {
    const answer = await ask("Write it? (y/n) ");
    if (!/^y(es)?$/i.test(answer.trim())) {
      say("Nothing was changed.");
      return 0;
    }
  }
  writeFileSync(path, next);
  say(
    `Done. Publish the site and open a page with ?sx_check=1 at the end of its address.`,
  );
  return 0;
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  const ask = async (question) => {
    // Nobody to answer (a build server, an agent's shell): changing nothing is the answer.
    if (!process.stdin.isTTY) {
      console.log("Nobody here to ask: run it again with --yes to write it.");
      return "n";
    }
    const lines = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    try {
      return await lines.question(question);
    } finally {
      lines.close();
    }
  };
  process.exitCode = await main(process.argv.slice(2), {
    folder: process.cwd(),
    ask,
    say: (text) => console.log(text),
  });
}
