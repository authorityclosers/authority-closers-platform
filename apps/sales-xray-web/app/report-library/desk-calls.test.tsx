// @vitest-environment happy-dom
/** Calls on a computer: a row that says what happened and whose call it was,
 *  and one seller's calls in the list's address. Fictional rows. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string;
    children: React.ReactNode;
  }) => (
    <a {...props} href={href}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
  }),
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => window.location.pathname,
}));
vi.mock("../acquisition-shell", () => ({
  AcquisitionShell: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));
vi.mock("../workspace-access", () => ({
  useWorkspaceAccess: () => ({
    authenticated: true,
    status: "ready",
    context: { personId: "p", sessionId: "s", tenantId: "t" },
    workspaces: [{ tenant_id: "t", kind: "organisation" }],
  }),
}));
vi.mock("../capture-setup/recording-check", () => ({
  RecordingLine: () => null,
}));
vi.mock("../capture-guard/recording-health-card", () => ({
  RecordingHealthCard: () => null,
}));
vi.mock("../display-clock", () => ({
  useDisplayDates: () => ({
    locale: "en-IN",
    timeZone: "Asia/Kolkata",
    today: "2026-11-13",
  }),
}));

import { firstSentence } from "./call-words";
import { sellersOf } from "./desk-calls";
import { leaveForList, returnAddress, takeLastRead } from "./list-address";
import type { ReportRow } from "./report-filter";
import { ReportLibrary } from "./report-library";
import { forgetReports, type readReports } from "./report-rows";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function row(n: number, more: Partial<ReportRow> = {}): ReportRow {
  const createdMs = Date.parse("2026-11-13T10:00:00Z") - n * 60_000;
  return {
    id: id(n),
    createdAt: new Date(createdMs).toISOString(),
    createdMs,
    day: "2026-11-13",
    prospect: `Example ${n}`,
    topic: "Sales call",
    summary: null,
    durationSeconds: 192,
    status: "Report ready",
    ready: true,
    active: false,
    source: "inbound_auto",
    saved: false,
    owner: null,
    ownerId: "p",
    outcome: null,
    ...more,
  };
}

const ROWS = [
  row(1, {
    owner: "Sneha Sample",
    ownerId: "q",
    outcome: "follow_up",
    summary:
      "Follow-up Set: buyer wants the price for two shops. They decide on Monday.",
  }),
  row(2, { nextFocus: "Ask who else decides before giving the price." }),
  row(3, {
    owner: "Asha Sample",
    ownerId: "r",
    ready: false,
    needsReview: true,
    status: "Not analysed",
  }),
];

describe("what a row says", () => {
  it("keeps the first sentence whole", () => {
    expect(firstSentence("Buyer agreed to pay. The rest follows.")).toBe(
      "Buyer agreed to pay. The rest follows.",
    );
    expect(firstSentence("Buyer wants a sample. They decide later.")).toBe(
      "Buyer wants a sample.",
    );
    // A short title or an amount ends no sentence.
    expect(firstSentence("Dr. Example asked for terms. Then left.")).toBe(
      "Dr. Example asked for terms.",
    );
    expect(firstSentence("The budget is about. 40 thousand")).toBe(
      "The budget is about. 40 thousand",
    );
    expect(firstSentence("No end here")).toBe("No end here");
  });

  it("counts each person's calls, the viewer first", () => {
    expect(sellersOf(ROWS)).toEqual([
      { key: "me", name: "You", calls: 1 },
      { key: "r", name: "Asha Sample", calls: 1 },
      { key: "q", name: "Sneha Sample", calls: 1 },
    ]);
    // Their numbers are of the calls a view shows; the names stay.
    expect(
      sellersOf(
        ROWS,
        ROWS.filter((item) => item.needsReview),
      ).map((item) => [item.name, item.calls]),
    ).toEqual([
      ["You", 0],
      ["Asha Sample", 1],
      ["Sneha Sample", 0],
    ]);
  });
});

describe("Calls on a computer", () => {
  let host: HTMLDivElement;
  let root: Root;
  const read: typeof readReports = async (_dates, _viewer, _signal, onPage) => {
    onPage?.(ROWS, true);
    return ROWS;
  };

  beforeEach(() => {
    (
      window as unknown as {
        happyDOM: { setViewport: (size: { width: number }) => void };
      }
    ).happyDOM.setViewport({ width: 1440 });
    forgetReports();
    sessionStorage.clear();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  async function open(address = "/analysis/calls") {
    window.history.replaceState(null, "", address);
    await act(async () => root.render(<ReportLibrary read={read} />));
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
  }
  const card = (n: number) =>
    host.querySelector<HTMLElement>(`[data-report-card="${id(n)}"]`);
  const shown = () =>
    [...host.querySelectorAll("[data-report-card]")].map((item) =>
      item.getAttribute("data-report-card"),
    );

  it("says what happened, how it ended and whose call it was", async () => {
    await open();
    expect(shown()).toEqual([id(1), id(2), id(3)]);
    // The verdict's own word is the chip; the line is what the buyer said.
    expect(card(1)?.textContent).toContain(
      "Buyer wants the price for two shops.",
    );
    expect(card(1)?.textContent).not.toContain("They decide on Monday");
    expect(card(1)?.textContent).toContain("Follow-up");
    expect(card(1)?.textContent).toContain("Sneha Sample");
    // No verdict: the one thing to do next time.
    expect(card(2)?.textContent).toContain("Ask who else decides");
    expect(card(2)?.textContent).toContain("You");
    // No report yet: its state, never a line about the buyer.
    expect(card(3)?.querySelector("[data-report-status]")?.textContent).toBe(
      "Needs review",
    );
    // The row itself opens the report: no button repeats it on every line.
    expect(host.textContent).not.toContain("Open report");
  });

  it("opens on the calls: one line for the count, no file kinds", async () => {
    await open();
    const card = host.querySelector("[data-calls-hero]");
    expect(card?.hasAttribute("data-slim")).toBe(true);
    expect(card?.textContent).toContain("Analyse a call");
    expect(card?.textContent).not.toContain("MP3");
  });

  it("keeps one seller's calls in the address, and for the way back", async () => {
    await open("/analysis/calls?seller=q");
    expect(shown()).toEqual([id(1)]);
    expect(host.querySelector("[data-report-count]")?.textContent).toBe(
      "1 of 3 calls",
    );
    host.addEventListener("click", (event) => event.preventDefault());
    await act(async () => card(1)?.querySelector("a")?.click());
    expect(returnAddress(id(1))).toBe("/analysis/calls?seller=q");
    // Everyone again: the address is the plain list's.
    const picker = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.startsWith("Whose calls"),
    );
    await act(async () => picker?.click());
    const everyone = [
      ...host.querySelectorAll<HTMLElement>("[role='option']"),
    ].find((option) => option.textContent?.startsWith("Everyone"));
    await act(async () => everyone?.click());
    expect(shown()).toHaveLength(3);
    expect(window.location.search).toBe("");
  });

  const whose = () =>
    [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.startsWith("Whose calls"),
    )?.textContent;

  it("names the seller the list is of, also before their calls are read", async () => {
    // The list comes page after page: this seller's call is on the second.
    let more = () => {};
    const slow: typeof readReports = async (_dates, _viewer, _s, onPage) => {
      onPage?.(ROWS.slice(1), false);
      await new Promise<void>((done) => (more = done));
      onPage?.(ROWS, true);
      return ROWS;
    };
    window.history.replaceState(null, "", "/analysis/calls?seller=q");
    await act(async () => root.render(<ReportLibrary read={slow} />));
    expect(whose()).toContain("One seller");
    await act(async () => more());
    expect(whose()).toContain("Sneha Sample");
    expect(shown()).toEqual([id(1)]);
  });

  it("keeps the seller's name in a view with none of their calls", async () => {
    await open("/analysis/calls?tab=review&seller=q");
    expect(shown()).toEqual([]);
    expect(whose()).toContain("Sneha Sample");
    expect(window.location.search).toBe("?tab=review&seller=q");
  });

  it("shows every call when the address names someone with none here", async () => {
    await open("/analysis/calls?seller=someone-elsewhere");
    expect(whose()).toContain("Everyone");
    expect(shown()).toHaveLength(3);
    expect(window.location.search).toBe("");
  });

  it("stands at the call that was just read, once", async () => {
    const at: (string | null)[] = [];
    const before = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      at.push(this.getAttribute("data-report-card"));
    };
    try {
      leaveForList(id(2));
      await open();
      await act(async () => {
        await new Promise((done) => setTimeout(done, 40));
      });
      expect(at).toEqual([id(2)]);
      expect(takeLastRead(id(2))).toBe(false);
    } finally {
      Element.prototype.scrollIntoView = before;
    }
  });
});
