import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  CallsReport,
  callsCsv,
  dayValue,
  idleLine,
  splitIdle,
} from "./calls-report";
import type { CallReport } from "./leads-client";
import { csvCell } from "../csv-export";
import { notify } from "../notice-center";

vi.mock("../notice-center", () => ({
  notify: vi.fn(),
  dismissNotice: vi.fn(),
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const REPORT: CallReport = {
  start: "2026-10-17",
  end: "2026-10-18",
  sellers: [
    {
      person_id: "p1",
      name: 'Asha "AK" Kulkarni, Pune',
      days: [
        {
          day: "2026-10-17",
          calls: 12,
          connected: 7,
          talk_seconds: 1830,
          missed: 1,
          mistakes: 2,
        },
        {
          day: "2026-10-18",
          calls: 0,
          connected: 0,
          talk_seconds: 0,
          missed: 0,
        },
      ],
      calls: 12,
      connected: 7,
      talk_seconds: 1830,
      missed: 1,
      mistakes: 2,
    },
  ],
};

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.mocked(notify).mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("makes a CSV with one row per seller per day", () => {
  expect(callsCsv(REPORT)).toBe(
    '"Seller","Date","Calls","Connected","Talk minutes","Missed calls","Called by mistake"\n' +
      '"Asha ""AK"" Kulkarni, Pune","2026-10-17","12","7","31","1","2"\n' +
      '"Asha ""AK"" Kulkarni, Pune","2026-10-18","0","0","0","0","0"\n',
  );
  expect(dayValue(new Date(2026, 9, 8))).toBe("2026-10-08");
});

it.each([
  "=1+1",
  "+1",
  "-1",
  "@SUM(A1)",
  "＝1",
  "＋1",
  "－1",
  "＠SUM(A1)",
  " \t=1",
  "\tName",
  "\rName",
  'Example, "Seller"\r\nName',
])("uses shared CSV escaping for seller %j", (name) => {
  expect(
    callsCsv({ ...REPORT, sellers: [{ ...REPORT.sellers[0], name }] }),
  ).toContain(`${csvCell(name)},"2026-10-17","12","7","31","1"`);
});

function changeStart(value: string) {
  const input = host.querySelector('input[type="date"]')!;
  Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

const csvButton = () =>
  Array.from(host.querySelectorAll("button")).find((button) =>
    button.textContent?.includes("CSV"),
  )!;

it("hides old rows and disables export during a changed-range request and failure, then retries", async () => {
  let fail!: (response: Response) => void;
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(REPORT))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          fail = resolve;
        }),
    );
  vi.stubGlobal("fetch", fetchMock);
  await act(async () => root.render(<CallsReport />));
  expect(csvButton().disabled).toBe(false);
  await act(async () => changeStart("2026-09-01"));
  expect(csvButton().disabled).toBe(true);
  expect(host.textContent).not.toContain("Asha");
  await act(async () =>
    fail(Response.json({ detail: "Check the dates." }, { status: 422 })),
  );
  expect(csvButton().disabled).toBe(true);
  expect(host.textContent).toContain("Check the dates.");
  fetchMock.mockResolvedValueOnce(
    Response.json({ ...REPORT, start: "2026-09-01" }),
  );
  await act(async () => vi.mocked(notify).mock.calls.at(-1)![0].action!.run());
  expect(csvButton().disabled).toBe(false);
  expect(host.textContent).toContain("Asha");
  expect(host.textContent).not.toContain("Check the dates.");
});

it("ignores a late response from a superseded date range", async () => {
  let late!: (response: Response) => void;
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(REPORT))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          late = resolve;
        }),
    )
    .mockResolvedValueOnce(
      Response.json({
        ...REPORT,
        sellers: [{ ...REPORT.sellers[0], name: "Current Example" }],
      }),
    );
  vi.stubGlobal("fetch", fetchMock);
  await act(async () => root.render(<CallsReport />));
  await act(async () => changeStart("2026-09-01"));
  await act(async () => changeStart("2026-09-02"));
  await act(async () =>
    late(
      Response.json({
        ...REPORT,
        sellers: [{ ...REPORT.sellers[0], name: "Stale Example" }],
      }),
    ),
  );
  expect(host.textContent).toContain("Current Example");
  expect(host.textContent).not.toContain("Stale Example");
  expect(csvButton().disabled).toBe(false);
});

it("keeps export disabled when returning to an earlier range that is being refreshed", async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce(REPORT)
    .mockImplementation(() => new Promise(() => undefined));
  await act(async () => root.render(<CallsReport read={read} />));
  const original = (
    host.querySelector('input[type="date"]') as HTMLInputElement
  ).value;
  await act(async () => changeStart("2026-09-01"));
  await act(async () => changeStart(original));
  expect(csvButton().disabled).toBe(true);
  expect(host.textContent).not.toContain("Asha");
});

it("offers sign-in rather than retrying an expired session", async () => {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({}, { status: 401 }));
  vi.stubGlobal("fetch", fetchMock);
  await act(async () => root.render(<CallsReport />));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(csvButton().disabled).toBe(true);
  expect(host.textContent).toContain("Sign in again to see your reports.");
  expect(vi.mocked(notify).mock.calls.at(-1)![0].action).toMatchObject({
    label: "Sign in",
  });
});

it("downloads the successfully selected range with its own filename and rows", async () => {
  const read = vi.fn(async (start: string, end: string) => ({
    ...REPORT,
    start,
    end,
  }));
  const createObjectURL = vi.fn().mockReturnValue("blob:fictional-report");
  const revokeObjectURL = vi.fn();
  const BrowserURL = URL;
  vi.stubGlobal(
    "URL",
    class extends BrowserURL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = revokeObjectURL;
    },
  );
  let filename = "";
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    filename = this.download;
  });
  await act(async () => root.render(<CallsReport read={read} />));
  await act(async () => changeStart("2026-09-01"));
  await act(async () => csvButton().click());
  const end = (
    host.querySelectorAll('input[type="date"]')[1] as HTMLInputElement
  ).value;
  expect(filename).toBe(`calls-by-seller-2026-09-01-to-${end}.csv`);
  expect(await (createObjectURL.mock.calls[0][0] as Blob).text()).toBe(
    callsCsv({ ...REPORT, start: "2026-09-01", end }),
  );
  expect(revokeObjectURL).toHaveBeenCalledWith("blob:fictional-report");
});

it("reads the last seven days and shows a column per day", async () => {
  const fetchMock = vi.fn<typeof fetch>(
    async () => new Response(JSON.stringify(REPORT)),
  );
  vi.stubGlobal("fetch", fetchMock);
  await act(async () => root.render(<CallsReport />));
  const url = new URL(String(fetchMock.mock.calls[0][0]), "https://x");
  expect(url.pathname).toMatch(/\/reports\/calls$/);
  const start = new Date(`${url.searchParams.get("start")}T00:00:00`);
  const end = new Date(`${url.searchParams.get("end")}T00:00:00`);
  expect(Math.round((end.getTime() - start.getTime()) / 86_400_000)).toBe(6);
  const table = host.querySelector('table[aria-label="Calls by seller"]')!;
  expect(table.querySelectorAll("thead th")).toHaveLength(8);
  expect(table.textContent).toContain("Asha");
  expect(table.textContent).toContain("12");
  expect(host.textContent).toContain("CSV");
  const totals = host.querySelector('[aria-label="Calls by seller totals"]')!;
  expect(totals.querySelectorAll("li")).toHaveLength(1);
  expect(totals.textContent).toContain("12 calls · 7 connected");
  expect(totals.textContent).toContain("· 2 by mistake");
});

it("names sellers without calls on one line instead of empty rows", () => {
  const idle = (name: string) => ({
    ...REPORT.sellers[0],
    person_id: name,
    name,
    calls: 0,
    connected: 0,
    mistakes: 0,
    talk_seconds: 0,
    missed: 0,
  });
  const report = {
    ...REPORT,
    sellers: [
      REPORT.sellers[0],
      ...["A", "B", "C", "D", "E", "F", "G", "H"].map(idle),
    ],
  };
  const { active, idle: none } = splitIdle(report);
  expect(active).toHaveLength(1);
  expect(idleLine(none.map((seller) => seller.name))).toBe(
    "A, B, C, D, E, F and 2 more",
  );
  // A header, every seller on every day, and the closing newline.
  expect(callsCsv(report).trimEnd().split(/\r?\n/)).toHaveLength(1 + 9 * 2);
});
