import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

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
