import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RecentCallItem } from "./recent-call-item";
import { readCallFacts, saveCallFact } from "../call-facts";
import {
  countsOf,
  forgetReports,
  KEPT_REPORTS,
  shelvedReports,
  shelveReports,
  type KeptReports,
} from "../report-library/report-rows";
import type { ReportRow } from "../report-library/report-filter";
import { readSpeakerProfiles, saveSpeakerProfiles } from "../speaker-profiles";
import { keepData, readKept, setKeptStoreForTests } from "./kept-data";

/** The code asked for that is not the list's own. */
const asked = vi.hoisted(() => [] as string[]);
vi.mock("../call-signals", () => {
  asked.push("the report's call signals");
  return { clearPromisesDone: () => true };
});
vi.mock("next/link", () => ({
  default: (props: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props} />
  ),
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const call = {
  id: "4f0c2a77-1b53-4c55-8d11-9f3a2b6e7c10",
  name: "Fictional call",
  date: "Sep 29, 2026",
};
const href = `/analysis/calls/${call.id}`;
let root: Root;
let host: HTMLDivElement;
const onChange = vi.fn();
let navigate: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  localStorage.clear();
  window.history.replaceState(null, "", href);
  navigate = vi.spyOn(window.location, "replace").mockImplementation(() => {});
  onChange.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(<RecentCallItem call={call} href={href} onChange={onChange} />),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

async function click(label: string) {
  const button = Array.from(host.querySelectorAll("button")).find(
    (item) =>
      item.textContent === label || item.getAttribute("aria-label") === label,
  )!;
  await act(async () => button.click());
}

async function confirmDelete() {
  await click("More options for Fictional call");
  await click("Delete…");
  expect(navigate).not.toHaveBeenCalled();
  expect(onChange).not.toHaveBeenCalled();
  await click("Delete");
}

function seedCallFacts() {
  saveCallFact(call.id, {
    kind: "value",
    id: "industry",
    value: "Carpentry",
  });
  saveSpeakerProfiles(call.id, {
    buyer: { name: "Fictional Buyer", role: "prospect", icon: null },
  });
  localStorage.setItem(
    `ac.xray.promises-done.v1:${call.id}`,
    '["s1:I will send the fictional brochure."]',
  );
}

it.each(["deleting", "deleted"])(
  "leaves the active report only after the server confirms %s",
  async (state) => {
    seedCallFacts();
    const fetcher = vi.fn(async () => Response.json({ state }));
    vi.stubGlobal("fetch", fetcher);
    await confirmDelete();
    expect(fetcher).toHaveBeenCalledWith(
      expect.stringContaining(`/submissions/${call.id}`),
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(onChange).toHaveBeenCalledExactlyOnceWith(null);
    expect(navigate).toHaveBeenCalledExactlyOnceWith("/analysis/calls");
    expect(readCallFacts(call.id)).toEqual({
      confirmed: {},
      values: {},
      numberLabels: {},
    });
    expect(readSpeakerProfiles(call.id)).toEqual({});
    expect(
      localStorage.getItem(`ac.xray.promises-done.v1:${call.id}`),
    ).toBeNull();
  },
);

it.each([403, 500, 200])(
  "keeps an unconfirmed deletion on screen (%s)",
  async (status) => {
    seedCallFacts();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ state: "ready" }, { status })),
    );
    await confirmDelete();
    expect(navigate).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      "Couldn’t delete this call. Try again.",
    );
    expect(readCallFacts(call.id).values.industry).toBe("Carpentry");
    expect(readSpeakerProfiles(call.id).buyer.name).toBe("Fictional Buyer");
    expect(
      localStorage.getItem(`ac.xray.promises-done.v1:${call.id}`),
    ).toContain("fictional brochure");
  },
);

it("takes a deleted call off Calls and Home, here and on this device, before the page starts anew", async () => {
  const me = JSON.stringify(["person", "session", "company"]);
  const row = (id: string, more: Partial<ReportRow>) =>
    ({ id, title: `Fictional ${id}`, ...more }) as ReportRow;
  const rows = [
    row(call.id, { ready: true, needsReview: true }),
    row("another", { ready: true, needsReview: false }),
  ];
  const disk = new Map<string, unknown>();
  const device = {
    all: async () => [...disk.values()] as never,
    // A phone's storage takes a moment: the page waits for it.
    put: async (entry: { name: string }) => {
      await new Promise((done) => setTimeout(done, 20));
      disk.set(entry.name, entry);
    },
    drop: async () => undefined,
    clear: async () => disk.clear(),
  };
  setKeptStoreForTests(device);
  shelveReports(me, { rows, complete: true });
  keepData(me, "home:panel:recent", {
    day: "2026-12-23",
    value: [{ id: call.id }, { id: "another" }],
  });
  await vi.waitFor(() => expect(disk.size).toBe(2));
  let atLeaving = "";
  navigate.mockImplementation(() => {
    atLeaving = JSON.stringify([...disk.values()]);
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ state: "deleted" })),
  );
  await confirmDelete();
  await act(async () => {
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
  });
  expect(shelvedReports(me)?.rows.map(({ id }) => id)).toEqual(["another"]);
  expect(atLeaving).toContain("another");
  expect(atLeaving).not.toContain(call.id);
  // The next start draws what the device holds.
  forgetReports();
  setKeptStoreForTests(device);
  expect(await readKept<KeptReports>(me, KEPT_REPORTS)).toEqual({
    rows: [rows[1]],
    complete: true,
    counts: countsOf([rows[1]]),
  });
  setKeptStoreForTests(null);
});

it("goes on after a delete when the device never answers", async () => {
  const me = JSON.stringify(["person", "session", "company"]);
  setKeptStoreForTests({
    all: async () => [],
    put: () => new Promise(() => {}),
    drop: async () => undefined,
    clear: async () => undefined,
  });
  keepData(me, "home:panel:recent", { day: "", value: [{ id: call.id }] });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ state: "deleted" })),
  );
  await confirmDelete();
  await act(async () => {
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce(), 3_000);
  });
  setKeptStoreForTests(null);
});

it("keeps a different open report when another recent call is deleted", async () => {
  window.history.replaceState(
    null,
    "",
    "/analysis/calls/eaed7960-d4d0-4675-bd34-5b6a7d9c598d",
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ state: "deleted" })),
  );
  await confirmDelete();
  expect(onChange).toHaveBeenCalledExactlyOnceWith(null);
  expect(navigate).not.toHaveBeenCalled();
});

it("opens Rename from its button without navigating the call link", async () => {
  expect(host.querySelector("a")?.title).toBe(call.name);
  await click("More options for Fictional call");
  await click("Rename");
  const input = host.querySelector<HTMLInputElement>(
    '[aria-label="Call name"]',
  );
  expect(input?.value).toBe(call.name);
  expect(document.activeElement).toBe(input);
  expect(navigate).not.toHaveBeenCalled();
});

it("shows an unnamed call as a muted Sales call beside its date", async () => {
  await act(async () =>
    root.render(
      <RecentCallItem
        call={{ ...call, name: "Untitled call" }}
        href={href}
        onChange={onChange}
      />,
    ),
  );
  const name = host.querySelector("[data-unnamed]");
  expect(name?.textContent).toBe("Sales call");
  expect(host.textContent).not.toContain("Untitled call");
  expect(host.textContent).toContain("Sep 29, 2026");
  expect(
    host.querySelector('[aria-label="More options for Sales call"]'),
  ).not.toBeNull();
});

it("offers only link actions on a teammate's call and says whose it is", async () => {
  await act(async () =>
    root.render(
      <RecentCallItem
        call={call}
        href={href}
        onChange={onChange}
        mine={false}
        owner="Quinn Fixture"
      />,
    ),
  );
  expect(host.querySelector("a")?.textContent).toContain("QF");
  expect(host.querySelector("a")?.textContent).toContain(
    "Quinn Fixture's call",
  );
  await click("More options for Fictional call");
  const items = Array.from(host.querySelectorAll('[role="menuitem"]'), (item) =>
    item.textContent?.trim(),
  );
  // The server refuses rename and delete for anyone but the owner.
  expect(items).toEqual(["Copy link", "Open in new tab"]);
});

it("marks the viewer's own call as theirs and keeps rename and delete", async () => {
  await act(async () =>
    root.render(
      <RecentCallItem
        call={call}
        href={href}
        onChange={onChange}
        mine
        owner="You"
      />,
    ),
  );
  expect(host.querySelector("[data-mine]")?.textContent).toContain("You");
  await click("More options for Fictional call");
  expect(
    Array.from(host.querySelectorAll('[role="menuitem"]'), (item) =>
      item.textContent?.trim(),
    ),
  ).toEqual(["Rename", "Copy link", "Open in new tab", "Delete…"]);
});

it("names who the call was with, whole or sliding, never cut short", async () => {
  const wide = vi
    .spyOn(HTMLElement.prototype, "scrollWidth", "get")
    .mockReturnValue(150);
  const room = vi
    .spyOn(HTMLElement.prototype, "clientWidth", "get")
    .mockReturnValue(90);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const shown = (name: string) =>
    act(async () =>
      root.render(
        <RecentCallItem
          call={{ ...call, name }}
          href={href}
          onChange={onChange}
        />,
      ),
    );
  const words = () => host.querySelector<HTMLElement>("a > span > span")!;
  try {
    await shown("Call with Venkatasubramanian Fictional");
    // The icon says it is a call; the tip has the whole name.
    expect(words().textContent).toBe("Venkatasubramanian Fictional");
    expect(host.querySelector("a")?.getAttribute("title")).toBe(
      "Call with Venkatasubramanian Fictional",
    );
    expect(words().parentElement?.dataset.sliding).toBe("");
    expect(words().parentElement?.style.getPropertyValue("--slide-by")).toBe(
      "-64px",
    );
    wide.mockReturnValue(60);
    await shown("Fees and batches");
    expect(words().textContent).toBe("Fees and batches");
    expect(words().parentElement?.dataset.sliding).toBeUndefined();
  } finally {
    wide.mockRestore();
    room.mockRestore();
  }
});

it("forgets a deleted call's ticked promises without the report's code", async () => {
  seedCallFacts();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ state: "deleted" })),
  );
  await confirmDelete();
  expect(
    localStorage.getItem(`ac.xray.promises-done.v1:${call.id}`),
  ).toBeNull();
  expect(asked).toEqual([]);
});
