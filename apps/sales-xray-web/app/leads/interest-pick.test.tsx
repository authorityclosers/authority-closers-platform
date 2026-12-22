import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InterestPick, interestKey, interestPills } from "./interest-pick";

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
});

const VALUES = [
  "Fictional Course A",
  "Fictional Course B",
  "Fictional Course C",
  "Fictional Course D",
  "Fictional Course E",
  "Fictional Course F",
  "Fictional Course G",
];

describe("Interested in after a call (SX-AFTERCALL)", () => {
  it("reads spellings as the server matches them", () => {
    expect(interestKey("  Fictional-Course   A ")).toBe("fictional course a");
  });

  it("offers the company's top six, the lead's own first when it isn't one", () => {
    expect(interestPills(VALUES, null)).toEqual(VALUES.slice(0, 6));
    expect(interestPills(VALUES, "fictional-course b")).toEqual(
      VALUES.slice(0, 6),
    );
    expect(interestPills(VALUES, "Fictional Course Z")[0]).toBe(
      "Fictional Course Z",
    );
    expect(interestPills([], null)).toEqual([]);
  });

  it("picks one, takes it back, and types one under Other", async () => {
    const changes: [string | null, boolean][] = [];
    const draw = (value: string | null, other: boolean) =>
      act(async () =>
        root.render(
          <InterestPick
            values={VALUES}
            current={null}
            value={value}
            other={other}
            onChange={(next, typed) => changes.push([next, typed])}
          />,
        ),
      );
    await draw(null, false);
    const pill = (label: string) =>
      [...host.querySelectorAll("button")].find(
        (button) => button.textContent === label,
      )!;
    expect(host.textContent).toContain("Interested in (optional)");
    expect(host.querySelectorAll("button")).toHaveLength(7);
    await act(async () => pill("Fictional Course B").click());
    expect(changes.at(-1)).toEqual(["Fictional Course B", false]);
    await draw("Fictional Course B", false);
    expect(pill("Fictional Course B").getAttribute("aria-pressed")).toBe(
      "true",
    );
    await act(async () => pill("Fictional Course B").click());
    expect(changes.at(-1)).toEqual([null, false]);
    expect(host.querySelector("input")).toBeNull();
    await act(async () => pill("Other").click());
    expect(changes.at(-1)).toEqual([null, true]);
    await draw(null, true);
    expect(host.querySelector("input")).not.toBeNull();
  });

  it("is a plain box when the company has no values yet", async () => {
    await act(async () =>
      root.render(
        <InterestPick
          values={[]}
          current={null}
          value={null}
          other={false}
          onChange={vi.fn()}
        />,
      ),
    );
    expect(host.querySelectorAll("button")).toHaveLength(0);
    expect(host.querySelector("input")?.getAttribute("aria-label")).toBe(
      "Interested in",
    );
  });
});
