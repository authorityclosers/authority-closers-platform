import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { subScreenAt } from "./settings-subscreens";
import { RowsOnDesk } from "./phone-rows";
import { ThingsToSend } from "./whatsapp-things";

const blank = {
  words: "",
  state: "missing",
  mark: "a1",
  takes: [] as string[],
};
const start = () => ({
  things: [
    {
      ...blank,
      id: "price_list",
      kind: "file",
      name: "Price list",
      takes: ["document", "image"],
    },
    { ...blank, id: "website", kind: "link", name: "Website" },
    {
      ...blank,
      id: "hours",
      kind: "text",
      name: "Opening hours",
      state: "ready",
      known: true,
      text: "Mon to Sat, 10 am to 7 pm",
      fixed: "Mon to Sat, 10 am to 7 pm",
      mark: "h1",
    },
  ],
  questions: [] as unknown[],
  unanswered: ["Is parking free?"],
  canManage: true,
});

let root: Root;
let host: HTMLDivElement;
let sent: {
  url: string;
  method: string;
  body: Record<string, unknown> | File;
}[];
let shelf: ReturnType<typeof start>;
let refuse: string | null;
let hold: Promise<void> | null;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  sent = [];
  shelf = start();
  refuse = null;
  hold = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = String(input).replace("/v1/lead-desk/whatsapp", "");
      const method = init.method ?? "GET";
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        });
      if (method === "GET") return json(shelf);
      sent.push({
        url,
        method,
        body:
          typeof init.body === "string"
            ? JSON.parse(init.body)
            : (init.body as File),
      });
      if (hold) await hold;
      if (refuse) return json({ detail: refuse }, 409);
      if (url.startsWith("/media")) return json({ id: "file-1" }, 201);
      return json(shelf);
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const show = () =>
  act(async () =>
    root.render(
      <RowsOnDesk>
        <ThingsToSend />
      </RowsOnDesk>,
    ),
  );
const button = (words: string) =>
  [...host.querySelectorAll("button")].find(
    (one) =>
      one.getAttribute("aria-label") === words ||
      one.textContent?.trim().startsWith(words),
  );
const tap = (node?: Element | null) => {
  if (!node) throw new Error("Nothing to tap");
  return act(async () => (node as HTMLElement).click());
};
const fold = (words: string) => button(words)?.closest("li") ?? null;
async function type(
  within: Element | null,
  selector: string,
  words: string,
): Promise<void> {
  const box = within?.querySelector<HTMLInputElement>(selector);
  if (!box) throw new Error(`No ${selector}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(box),
      "value",
    )!.set!.call(box, words);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("has an address of its own", () => {
  expect(subScreenAt("/settings/apps/whatsapp/things")?.title).toBe(
    "Things to send",
  );
});

it("asks for one paste, and saves only that", async () => {
  await show();
  const row = fold("Website")!;
  await tap(button("Website"));
  // The one missing part: no name, no words to fill first.
  expect(row.querySelectorAll("input:not([hidden]), textarea")).toHaveLength(1);
  await type(row, "input:not([hidden])", "homes.example");
  await tap([...row.querySelectorAll("button")].at(-1));
  expect(sent).toEqual([
    {
      url: "/things/website",
      method: "PUT",
      body: { link: "homes.example", seen: "a1" },
    },
  ]);
});

it("takes a missing file with one pick", async () => {
  await show();
  const field = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  expect(field.accept).toContain(".pdf");
  expect(field.accept).not.toContain("video");
  const file = new File(["%PDF"], "prices.pdf", { type: "application/pdf" });
  Object.defineProperty(field, "files", { value: [file] });
  await act(async () => {
    field.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => {
    await vi.waitFor(() => expect(sent).toHaveLength(2));
  });
  expect(sent[1]).toEqual({
    url: "/things/price_list",
    method: "PUT",
    body: { mediaId: "file-1", seen: "a1" },
  });
});

it("starts from what the company told us, and shows it as they will read it", async () => {
  await show();
  expect(button("Opening hours")?.textContent).toContain(
    "Mon to Sat, 10 am to 7 pm",
  );
  await tap(button("Opening hours"));
  await tap(host.querySelector('[role="switch"]'));
  expect(sent[0]).toMatchObject({
    url: "/things/hours",
    body: { on: false, seen: "h1" },
  });
});

it("says how long a name may be, and how much of it is used", async () => {
  await show();
  const row = fold("Something of your own")!;
  await tap(button("Something of your own"));
  expect(row.textContent).toContain("20 letters at most0 of 20");
  await type(row, "input:not([hidden])", "Price list");
  expect(row.textContent).toContain("10 of 20");
});

it("adds a thing of their own once, however often Save is tapped", async () => {
  await show();
  const row = fold("Something of your own")!;
  await tap(button("Something of your own"));
  await tap(
    [...row.querySelectorAll("button")].find((b) => b.textContent === "Words"),
  );
  await type(row, "textarea", "फी माहितीसाठी आम्हाला लिहा.");
  await type(row, "input:not([hidden])", "फी माहिती");
  let done = () => {};
  hold = new Promise((resolve) => (done = resolve));
  const save = [...row.querySelectorAll("button")].at(-1)!;
  await act(async () => {
    save.click();
    save.click();
  });
  expect(sent).toHaveLength(1);
  refuse = "Check your connection and try again.";
  await act(async () => done());
  // The answer was lost: the next try carries the same id.
  refuse = null;
  hold = null;
  await tap([...row.querySelectorAll("button")].at(-1));
  expect(sent).toHaveLength(2);
  const [first, second] = sent.map((one) => one.body as { commandId: string });
  expect(second.commandId).toBe(first.commandId);
});

it("keeps an answer to a question people ask", async () => {
  await show();
  const row = fold("Is parking free?")!;
  await tap(button("Is parking free?"));
  await type(row, "textarea", "Yes, for visitors.");
  await tap([...row.querySelectorAll("button")].at(-1));
  expect(sent[0].body).toEqual({
    question: "Is parking free?",
    answer: "Yes, for visitors.",
    was: "Is parking free?",
  });
});

it("is not a seller's to fill", async () => {
  shelf.canManage = false;
  await show();
  expect(host.textContent).toContain("Your manager fills this list");
  expect(host.querySelector("input")).toBeNull();
});
