// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { WaNumber } from "../leads/whatsapp-client";
import {
  costWords,
  limitWords,
  nearWords,
  typedRupees,
  type WaMonthlyLimit,
} from "../leads/whatsapp-money";
import { LimitLine, MonthlyLimit } from "./whatsapp-limit";

const limit = (more: Partial<WaMonthlyLimit> = {}): WaMonthlyLimit => ({
  rupees: 500,
  used: 3.2,
  near: false,
  full: false,
  revision: 2,
  ...more,
});
const number = (more: Partial<WaMonthlyLimit> = {}) =>
  ({
    id: "n-1",
    displayNumber: "+91 90000 00000",
    monthlyLimit: limit(more),
  }) as WaNumber;

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
let sent: { url: string; body: Record<string, unknown> }[];
const saved = vi.fn();

beforeEach(() => {
  sent = [];
  saved.mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      sent.push({ url, body: JSON.parse(String(init.body)) });
      return Response.json({ configured: true, numbers: [], templates: [] });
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

const show = (more: Partial<WaMonthlyLimit> = {}) =>
  act(async () =>
    root.render(
      <MonthlyLimit
        number={number(more)}
        onSaved={saved}
        dock={({ dirty, ready, onSave }) =>
          dirty ? (
            <button type="button" disabled={!ready} onClick={onSave}>
              Save
            </button>
          ) : null
        }
      />,
    ),
  );
const button = (words: string) =>
  [...host.querySelectorAll("button")].find(
    (item) => item.textContent === words,
  );
const tap = (words: string) => act(async () => button(words)!.click());
const type = (text: string) =>
  act(async () => {
    const input = host.querySelector("input")!;
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

it("says what is used, never less than it is and never a bare 0", () => {
  expect(limitWords(limit())).toBe("₹4 of ₹500 used");
  expect(limitWords(limit({ used: 0 }))).toBe("₹500 a month, none used yet");
  expect(limitWords(limit({ rupees: null, used: 0 }))).toBe("No limit");
  expect(limitWords(limit({ rupees: null, used: 1200.01 }))).toBe(
    "No limit, ₹1,201 used this month",
  );
});

it("tells what a send costs and when it doesn't fit", () => {
  expect(costWords({ rupees: 101.9, left: null, fits: true })).toBe(
    "Costs about ₹102.",
  );
  expect(costWords({ rupees: 101.9, left: 196.8, fits: true })).toBe(
    "Costs about ₹102. ₹196 is left this month.",
  );
  expect(costWords({ rupees: 101.9, left: 40.5, fits: false })).toContain(
    "only ₹40 is left this month",
  );
  expect(costWords({ rupees: 101.9, left: 0.1, fits: false })).toContain(
    "limit is reached",
  );
});

it("takes whole rupees only", () => {
  expect(typedRupees("₹1,000")).toBe(1000);
  for (const bad of ["", "0", "-5", "2.5", "lots", "1000001", "99999999"])
    expect(typedRupees(bad)).toBeNull();
});

it("speaks up from most of the limit on", async () => {
  expect(nearWords(limit())).toBeNull();
  await act(async () =>
    root.render(<LimitLine number={number({ used: 410, near: true })} />),
  );
  expect(host.textContent).toContain("₹410 of this month’s ₹500 is used");
  expect(nearWords(limit({ used: 500, near: true, full: true }))).toContain(
    "limit is reached",
  );
});

it("saves a quick pick, with the revision it was read at", async () => {
  await show();
  expect(button("Save")).toBeUndefined();
  await tap("₹1,000");
  await tap("Save");
  expect(sent[0].url).toBe("/v1/lead-desk/whatsapp/numbers/n-1/monthly-limit");
  expect(sent[0].body).toMatchObject({ rupees: 1000, revision: 2 });
  expect(saved).toHaveBeenCalledOnce();
});

it("takes the limit off only by its own button, not by an empty field", async () => {
  await show();
  await type("");
  expect(button("Save")!.disabled).toBe(true);
  await tap("No limit");
  await tap("Save");
  expect(sent[0].body).toMatchObject({ rupees: null });
});

it("never saves a wrong amount, and says a low one stops messages now", async () => {
  await show({ used: 300 });
  await type("0");
  expect(button("Save")!.disabled).toBe(true);
  expect(host.textContent).toContain("Type whole rupees");
  await type("200");
  expect(host.textContent).toContain("nothing more goes out this month");
  expect(button("Save")!.disabled).toBe(false);
});
