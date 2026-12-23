import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  COMMAND_SEARCH_DELAY_MS,
  CommandBar,
  matchCommands,
  tileBeside,
  type Command,
} from "./command-bar";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const command = (
  label: string,
  group = "Go to",
  extra: Partial<Command> = {},
): Command => ({
  id: label,
  group,
  label,
  icon: null,
  run: vi.fn(),
  ...extra,
});

it("finds commands by the start of any word, a label's own start first", () => {
  const home = command("Home", "Go to", { keywords: "dashboard sales" });
  const leads = command("Leads");
  const add = command("Add a lead", "Actions");
  expect(matchCommands([home, leads, add], "").map((c) => c.id)).toEqual([
    "Home",
    "Leads",
    "Add a lead",
  ]);
  expect(matchCommands([home, leads, add], "dash").map((c) => c.id)).toEqual([
    "Home",
  ]);
  // "Leads" starts with the word; "Add a lead" only contains it.
  expect(matchCommands([add, leads], "LEAD").map((c) => c.id)).toEqual([
    "Leads",
    "Add a lead",
  ]);
  expect(matchCommands([home, leads], "nothing here")).toEqual([]);
  // A word must start a word: "as" is not found inside "sales".
  expect(matchCommands([home], "as")).toEqual([]);
});

async function render(
  commands: Command[],
  search?: (text: string, signal: AbortSignal) => Promise<Command[]>,
) {
  const onClose = vi.fn();
  await act(async () =>
    root.render(
      <CommandBar open onClose={onClose} commands={commands} search={search} />,
    ),
  );
  const input = document.querySelector<HTMLInputElement>(
    'input[role="combobox"]',
  )!;
  const type = async (value: string) =>
    act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!;
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const press = async (key: string) =>
    act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
    });
  const options = () =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].map(
      (option) => option.textContent,
    );
  return { onClose, input, type, press, options };
}

it("lists places and actions, filters as you type, and opens with Enter", async () => {
  const home = command("Home");
  const chats = command("Chats");
  const add = command("Add a lead", "Actions");
  const bar = await render([home, chats, add]);
  // At rest the actions come first, as tiles, then the places (owner, 11 Dec 2026).
  expect(bar.options()).toEqual(["Add a lead", "Home", "Chats"]);
  expect(
    [...document.querySelectorAll('[role="group"]')].map((group) =>
      group.getAttribute("aria-label"),
    ),
  ).toEqual(["Actions", "Go to"]);
  await bar.type("ch");
  expect(bar.options()).toEqual(["Chats"]);
  await bar.press("Enter");
  expect(chats.run).toHaveBeenCalledTimes(1);
  expect(bar.onClose).toHaveBeenCalledTimes(1);
});

it("opens on what was open last, and keeps the menu's places for typed words", async () => {
  const lead = command("Meera Fictional", "Recent");
  const chats = { ...command("Chats"), typedOnly: true };
  const add = command("Add a lead", "Actions");
  const bar = await render([chats, add, lead]);
  expect(bar.options()).toEqual(["Meera Fictional", "Add a lead"]);
  // Typed words find leads themselves: the same one never stands twice.
  await bar.type("me");
  expect(bar.options()).toEqual([]);
  await bar.type("ch");
  expect(bar.options()).toEqual(["Chats"]);
});

it("moves through the results with the arrow keys, round the ends", async () => {
  const one = command("One");
  const two = command("Two");
  const bar = await render([one, two]);
  const selected = () =>
    document.querySelector('[role="option"][aria-selected="true"]')
      ?.textContent;
  expect(selected()).toBe("One");
  await bar.press("ArrowDown");
  expect(selected()).toBe("Two");
  expect(bar.input.getAttribute("aria-activedescendant")).toBe(
    document.querySelector('[role="option"][aria-selected="true"]')?.id,
  );
  await bar.press("ArrowDown");
  expect(selected()).toBe("One");
  await bar.press("ArrowUp");
  await bar.press("Enter");
  expect(two.run).toHaveBeenCalledTimes(1);
});

it("keeps the row the arrow keys reach in view", async () => {
  const seen = vi
    .spyOn(Element.prototype, "scrollIntoView")
    .mockImplementation(() => {});
  const bar = await render([command("One"), command("Two")]);
  await bar.press("ArrowDown");
  expect(seen).toHaveBeenCalledWith({ block: "nearest" });
  expect(seen.mock.contexts[0]).toBe(
    document.querySelector('[role="option"][aria-selected="true"]'),
  );
  seen.mockRestore();
});

it("moves up and down by rows where the choices are tiles", () => {
  // Three across: 0 1 2, then 3 4 5, then 6.
  const tiles = Array.from({ length: 7 }, (_, at) => {
    const tile = document.createElement("div");
    tile.getBoundingClientRect = () =>
      new DOMRect((at % 3) * 100, Math.floor(at / 3) * 50, 90, 40);
    return tile;
  });
  expect(tileBeside(tiles, 1, true)).toBe(4);
  expect(tileBeside(tiles, 4, false)).toBe(1);
  expect(tileBeside(tiles, 5, true)).toBe(6);
  expect(tileBeside(tiles, 6, true)).toBe(-1);
  // Not laid out: the caller takes the next one in the list.
  expect(tileBeside([document.createElement("div")], 0, true)).toBe(-1);
});

it("asks for leads after a short pause, from two letters, and adds them", async () => {
  vi.useFakeTimers();
  const asha = command("Asha Fictional", "Leads", { hint: "New · Pune" });
  const search = vi.fn(async (text: string) =>
    text.startsWith("a") ? [asha] : [],
  );
  const bar = await render([command("Home")], search);
  await bar.type("a");
  await act(async () => vi.advanceTimersByTime(COMMAND_SEARCH_DELAY_MS));
  expect(search).not.toHaveBeenCalled();
  await bar.type("as");
  // Until the page's search answers, the bar says it is looking.
  expect(document.querySelector('[role="status"]')?.textContent).toContain(
    "Looking for leads",
  );
  await act(async () => vi.advanceTimersByTime(COMMAND_SEARCH_DELAY_MS - 1));
  expect(search).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTime(1));
  expect(search).toHaveBeenCalledWith("as", expect.any(AbortSignal));
  expect(bar.options()).toEqual(["Asha FictionalNew · Pune"]);
  expect(document.querySelector('[role="status"]')).toBeNull();
  await bar.type("zz");
  await act(async () => vi.advanceTimersByTime(COMMAND_SEARCH_DELAY_MS));
  expect(document.body.textContent).toContain("Nothing matches “zz”");
});

// ph2-27 (phone QA, 1 Nov 2026): a lead's Call is a small button beside its row.
it("puts a row's quick action in a small button beside it", async () => {
  vi.useFakeTimers();
  const call = vi.fn();
  const asha = command("Asha Fictional", "Leads", {
    aside: {
      label: "Call Asha Fictional, ends in 3210",
      icon: null,
      run: call,
    },
  });
  const bar = await render([], async () => [asha]);
  await bar.type("as");
  await act(async () => vi.advanceTimersByTime(COMMAND_SEARCH_DELAY_MS));
  expect(bar.options()).toEqual(["Asha Fictional"]);
  const button = document.querySelector<HTMLButtonElement>(
    'button[aria-label="Call Asha Fictional, ends in 3210"]',
  )!;
  expect(button.closest('[role="option"]')).toBeNull();
  await act(async () => button.click());
  expect(call).toHaveBeenCalledTimes(1);
  expect(asha.run).not.toHaveBeenCalled();
  expect(bar.onClose).toHaveBeenCalledTimes(1);
});

it("keeps the search sheet one height while a search answers", () => {
  // The QA robot, 9 Nov 2026 (d63e649a): the results area took the height
  // of its results, between a minimum and a maximum, so the sheet shrank and
  // its top dropped by 117 px when the answer came.
  const css = readFileSync(
    join(process.cwd(), "app/ui/command-bar.module.css"),
    "utf8",
  );
  const results = /\n\.results \{([^}]*)\}/.exec(css)?.[1] ?? "";
  expect(results).toContain("height: min(64dvh, 520px);");
  expect(results).not.toContain("min-height");
  expect(results).not.toContain("max-height");
  expect(results).toContain("overflow-y: auto;");
  // Nor as a corner card comes and goes, on a computer: the sheet's room for
  // it is taken back.
  const computer = css.slice(css.indexOf("@media (min-width: 900px)"));
  expect(/\n {2}\.results \{([^}]*)\}/.exec(computer)?.[1]).toContain(
    "margin-bottom: calc(-1 * var(--sx-sheet-room, 0px));",
  );
});

it("lets filler words in what was typed pass, and finds by them alone", () => {
  const help = {
    id: "help",
    group: "Go to",
    label: "Help & support",
    icon: null,
    run: () => undefined,
  };
  const roles = {
    id: "roles",
    group: "Go to",
    label: "Team",
    hint: "People and roles",
    icon: null,
    run: () => undefined,
  };
  expect(
    matchCommands([help, roles], "help and support").map((c) => c.id),
  ).toEqual(["help"]);
  expect(
    matchCommands([help, roles], "team and roles").map((c) => c.id),
  ).toEqual(["roles"]);
  // Only filler typed: it still finds the words it starts.
  expect(matchCommands([help, roles], "and").map((c) => c.id)).toEqual([
    "roles",
  ]);
});

it("counts what it found, never the line that shows them all", async () => {
  const found = (id: string, about?: boolean): Command => ({
    id,
    group: "Leads",
    label: `Asha ${id}`,
    icon: null,
    run: () => undefined,
    about,
  });
  const { type } = await render([found("one"), found("two")]);
  const group = () =>
    document.querySelector('[role="group"][aria-label="Leads"]')?.textContent;
  await type("asha");
  expect(group()).toMatch(/^Leads2/);
  await render([found("one"), found("two"), found("all", true)]);
  await type("asha");
  expect(group()).toMatch(/^LeadsAsha/);
});
