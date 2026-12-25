import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { NewChat } from "./new-chat";

const LEAD = "11111111-1111-4111-8111-111111111111";
let root: Root;
let host: HTMLDivElement;
let calls: string[];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${String(input)}`);
      return Response.json({
        leads: String(input).includes("nobody")
          ? []
          : [
              {
                lead_id: LEAD,
                name: "asha fictional",
                phone: "+91 00000 11111",
              },
            ],
        total: 1,
      });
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
const wait = (ms: number) =>
  act(async () => await new Promise((done) => setTimeout(done, ms)));

it("finds a lead and opens their chat, sending nothing", async () => {
  const onPick = vi.fn();
  await act(async () =>
    root.render(
      <NewChat open manages={false} onClose={() => {}} onPick={onPick} />,
    ),
  );
  await wait(20);
  const pick = document.querySelector<HTMLButtonElement>(
    '[data-sx-feature="chats_new_pick"]',
  )!;
  expect(pick.textContent).toContain("Asha Fictional");
  expect(pick.textContent).toContain("+91 00000 11111");
  await act(async () => pick.click());
  expect(onPick).toHaveBeenCalledWith(LEAD, "Asha Fictional");
  expect(calls.every((call) => call.startsWith("GET "))).toBe(true);
});

it("says plainly when nobody fits", async () => {
  await act(async () =>
    root.render(<NewChat open manages onClose={() => {}} onPick={() => {}} />),
  );
  await wait(20);
  const field = document.querySelector<HTMLInputElement>(
    'input[type="search"]',
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(field, "nobody");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await wait(320);
  expect(document.body.textContent).toContain(
    "No lead by that name or number.",
  );
});
