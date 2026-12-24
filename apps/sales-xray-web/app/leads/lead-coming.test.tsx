import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { resetBackCloseForTests, useBackClose } from "../ui/back-close";
import { late } from "../ui/late";
import { LeadComing } from "./lead-coming";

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
  resetBackCloseForTests();
});

type Props = Parameters<typeof LeadComing>[0];
const outline = () => document.querySelector("[data-lead-opening]");

it.each(["page", "sheet"] as const)(
  "a tapped lead's outline (%s) stands at once, closes, and gives way to the lead",
  async (framed) => {
    let come: () => void = () => undefined;
    const Lead = late<Props>(
      () =>
        new Promise((resolve) => {
          come = () => resolve(() => <p id="lead">The lead</p>);
        }),
      LeadComing,
    );
    const onClose = vi.fn();
    act(() =>
      root.render(<Lead leadId="lead-1" framed={framed} onClose={onClose} />),
    );
    expect(outline()).not.toBeNull();
    act(() =>
      document
        .querySelector<HTMLButtonElement>(
          '[data-sx-feature="leads_lead_coming_close"]',
        )!
        .click(),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => come());
    expect(outline()).toBeNull();
    expect(host.querySelector("#lead")).not.toBeNull();
  },
);

it("beside a computer's list, and with no lead, nothing covers the page", () => {
  act(() =>
    root.render(<LeadComing inline leadId="lead-1" onClose={vi.fn()} />),
  );
  expect(outline()).toBeNull();
  act(() => root.render(<LeadComing leadId={null} onClose={vi.fn()} />));
  expect(outline()).toBeNull();
});

it("Leads and Home both show it while the lead's code comes", () => {
  for (const file of ["leads-page.tsx", "../dashboard/home-lead.tsx"])
    expect(readFileSync(join(__dirname, file), "utf8")).toMatch(
      /const LeadSheet = late\([^;]*LeadComing,\s*\);/,
    );
});

it("the phone's Back closes it, and the lead takes its place in the history over", async () => {
  let come: () => void = () => undefined;
  function Real({ leadId, onClose }: Props) {
    useBackClose(!!leadId, onClose);
    return <p id="lead">The lead</p>;
  }
  const Lead = late<Props>(
    () =>
      new Promise((resolve) => {
        come = () => resolve(Real);
      }),
    LeadComing,
  );
  const onClose = vi.fn();
  const added = vi.spyOn(window.history, "pushState");
  const travelled = vi.spyOn(window.history, "go");
  await act(async () =>
    root.render(<Lead leadId="lead-1" onClose={onClose} />),
  );
  expect(outline()).not.toBeNull();
  // One step of its own, so Back doesn't leave the list under it.
  expect(added).toHaveBeenCalledTimes(1);
  await act(async () => come());
  expect(host.querySelector("#lead")).not.toBeNull();
  expect(added).toHaveBeenCalledTimes(1);
  expect(travelled).not.toHaveBeenCalled();
  added.mockRestore();
  travelled.mockRestore();
});

it("Back while it stands closes it", async () => {
  const onClose = vi.fn();
  await act(async () =>
    root.render(<LeadComing leadId="lead-1" onClose={onClose} />),
  );
  await act(async () => {
    window.history.replaceState({}, "");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("on a computer no sheet rises from below for one that comes from the side", () => {
  const css = readFileSync(join(__dirname, "lead-coming.module.css"), "utf8");
  expect(css).toMatch(
    /@media \(min-width: 900px\) \{\s*\.scrim \{\s*display: none;/,
  );
});
