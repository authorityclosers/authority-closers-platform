// @vitest-environment happy-dom
// The lead's page before a call (23 Dec 2026): what they want, how the last
// call went, and the folded groups.
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";

import { Fold } from "./lead-fold";
import { lastCallOf, wantsOf } from "./lead-now";
import { StageTrack } from "./lead-now-parts";
import type { LeadEvent } from "./leads-client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const event = (over: Partial<LeadEvent>) =>
  ({
    kind: "call",
    at: "2026-12-22T10:00:00Z",
    actor_name: "Asha Fictional",
    ...over,
  }) as LeadEvent;

it("says what they want from the interest, then the form's own words", () => {
  const answers = [
    { label: "Budget?", value: "50 to 60 lakh" },
    { label: "Home loan", value: "Yes" },
    { label: "Team size", value: "12" },
    { label: "Visit", value: "This weekend" },
    { label: "Page", value: "https://example.com/a" },
  ];
  expect(wantsOf("2 BHK", answers)).toEqual({
    main: "2 BHK",
    more: "50 to 60 lakh · Team size: 12 · This weekend",
  });
  expect(wantsOf(null, answers)?.main).toBe("50 to 60 lakh");
  // Nothing known, nothing said.
  expect(wantsOf("  ", [{ label: "Home loan", value: "no" }])).toBeNull();
  expect(wantsOf("2 BHK", [])).toEqual({ main: "2 BHK", more: null });
});

it("says how the last call went, with a length only where it was measured", () => {
  const call = event({
    connected: true,
    via: "phone",
    duration_seconds: 252,
  } as Partial<LeadEvent>);
  const answer = event({
    kind: "result",
    at: "2026-12-22T10:06:00Z",
    connected: true,
    note: "Asked for the price list",
  });
  expect(lastCallOf([answer, call])).toEqual({
    title: "Talked 4 min",
    said: "Asked for the price list",
    reached: true,
  });
  // An estimate is no length, and an answer days later is not that call's.
  expect(
    lastCallOf([answer, { ...call, estimated: true } as LeadEvent])?.title,
  ).toBe("Talked");
  expect(
    lastCallOf([answer, { ...call, at: "2026-12-19T10:00:00Z" }])?.title,
  ).toBe("Talked");
  expect(
    lastCallOf([
      event({ kind: "result", connected: false, reason_label: "Busy" }),
    ])?.title,
  ).toBe("Busy");
  expect(lastCallOf([event({ direction: "missed" })])?.title).toBe(
    "They called, nobody answered",
  );
});

it("claims nothing about a call whose end nobody knows, a mistake or an answer taken back", () => {
  expect(lastCallOf([])).toBeNull();
  expect(lastCallOf([event({})])).toBeNull();
  expect(lastCallOf([event({ mistake: true, connected: true })])).toBeNull();
  expect(
    lastCallOf([
      event({ kind: "result", connected: true, answer_undone: true }),
    ]),
  ).toBeNull();
});

it("keeps what is in a shut group mounted, out of sight and out of reach", async () => {
  function Page() {
    const [open, setOpen] = useState(false);
    return (
      <Fold
        title="Details"
        count={0}
        icon={null}
        feature="x"
        open={open}
        onToggle={setOpen}
      >
        <input aria-label="City" />
      </Fold>
    );
  }
  await act(async () => root.render(<Page />));
  const button = host.querySelector("button")!;
  const field = host.querySelector("input")!;
  const body = document.getElementById(button.getAttribute("aria-controls")!)!;
  field.value = "Nashik";
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(body.hidden).toBe(true);
  // Never a bare 0 beside the name.
  expect(button.textContent).toBe("Details");
  await act(async () => button.click());
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(body.hidden).toBe(false);
  expect(host.querySelector("input")).toBe(field);
  expect(field.value).toBe("Nashik");
});

it("says how far along the path a lead is", async () => {
  const steps = ["new", "open", "keen", "won"].map((key) => ({
    key,
    label: key,
  }));
  await act(async () =>
    root.render(
      <StageTrack
        steps={steps}
        current="keen"
        open={false}
        onToggle={() => undefined}
      />,
    ),
  );
  const track = host.querySelector("button")!;
  expect(track.getAttribute("aria-label")).toBe("Step 3 of 4: show the path");
  expect(
    [...track.children].map((bar) => bar.getAttribute("data-state")),
  ).toEqual(["done", "done", "now", "ahead"]);
});
