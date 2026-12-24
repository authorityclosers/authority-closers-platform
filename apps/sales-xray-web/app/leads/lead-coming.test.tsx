import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { resetBackCloseForTests, useBackClose } from "../ui/back-close";
import { late } from "../ui/late";
import { Sheet } from "../ui/sheet";
import { LeadComing, leadComingStands } from "./lead-coming";
import { readLead, setAheadScope } from "./leads-client";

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
      /const LeadSheet = late\([^;]*LeadComing,[^;]*\);/,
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

it("over Home the lead fills its outline's sheet, with no second rise", async () => {
  const played: Element[] = [];
  Element.prototype.animate = function (this: Element) {
    played.push(this);
    return { finished: Promise.resolve(), cancel: () => undefined } as never;
  };
  try {
    let come: () => void = () => undefined;
    const Lead = late<Props>(
      () =>
        new Promise((resolve) => {
          come = () =>
            resolve(function Real({ leadId, onClose }: Props) {
              const [settled] = useState(leadComingStands);
              return (
                <Sheet
                  open={!!leadId}
                  title="The lead"
                  onClose={onClose}
                  settled={settled}
                >
                  <p id="lead">The lead</p>
                </Sheet>
              );
            });
        }),
      LeadComing,
    );
    const draw = (leadId: string | null) =>
      act(async () =>
        root.render(<Lead framed="sheet" leadId={leadId} onClose={vi.fn()} />),
      );
    await draw("lead-1");
    expect(outline()?.closest("dialog")?.open).toBe(true);
    expect(played.length).toBeGreaterThan(0);

    played.length = 0;
    await act(async () => come());
    expect(outline()).toBeNull();
    expect(
      document.querySelector("#lead")?.closest("dialog")?.hasAttribute("open"),
    ).toBe(true);
    expect(played).toHaveLength(0);
    expect(leadComingStands()).toBe(false);

    // Closed and opened again, it rises as any sheet does.
    await draw(null);
    await act(async () => new Promise((done) => setTimeout(done, 400)));
    played.length = 0;
    await draw("lead-2");
    expect(played.length).toBeGreaterThan(0);
  } finally {
    delete (Element.prototype as Partial<Element>).animate;
  }
});

it("reads the lead while its outline stands, and the lead's page takes that answer", async () => {
  const fetched = vi.fn(
    async () =>
      new Response(JSON.stringify({ lead: { lead_id: "lead-1" }, events: [] })),
  );
  vi.stubGlobal("fetch", fetched);
  setAheadScope("someone");
  try {
    await act(async () =>
      root.render(<LeadComing leadId="lead-1" onClose={vi.fn()} />),
    );
    expect(fetched).toHaveBeenCalledTimes(1);
    expect((await readLead("lead-1")).lead.lead_id).toBe("lead-1");
    expect(fetched).toHaveBeenCalledTimes(1);
  } finally {
    setAheadScope(null);
    vi.unstubAllGlobals();
  }
});

it("a tap on a row in Leads paints the outline before the lead is drawn; over Home the sheet rises as before", () => {
  const page = readFileSync(join(__dirname, "leads-page.tsx"), "utf8");
  expect(page).toMatch(
    /const LeadSheet = late\([^;]*LeadComing,[^;]*\(\{ inline \}\) => !inline,\s*\);/,
  );
});

it("the lead's page draws its outline where the tap's outline stood", () => {
  const css = readFileSync(join(__dirname, "lead-page.module.css"), "utf8");
  expect(css).toMatch(/\.body > \[data-outline\] \{\s*padding: 0;\s*\}/);
});
