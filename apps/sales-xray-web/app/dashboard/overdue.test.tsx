import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The New layout on a computer; off by default.
const desktopUi = vi.hoisted(() => ({ calm: false }));
vi.mock("../shell/calm/desktop-ui", async (original) => ({
  ...(await original<typeof import("../shell/calm/desktop-ui")>()),
  useDesktopUi: () => desktopUi.calm,
}));

import { resetHomeReads } from "./home-load";
import { useOverdue, type Whose } from "./overdue";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let asked: string[];

function Count({ asked, whose }: { asked: boolean; whose?: Whose }) {
  return <p>{useOverdue(asked, whose) ?? "none"}</p>;
}
const draw = async (asked = true, whose?: Whose) => {
  await act(async () => root.render(<Count asked={asked} whose={whose} />));
  await act(async () => new Promise((done) => setTimeout(done, 0)));
};

beforeEach(() => {
  asked = [];
  desktopUi.calm = false;
  resetHomeReads();
  // Made-up counts: 40 late, 12 of them on the New layout's list.
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input) => {
      asked.push(String(input));
      return Response.json({
        leads: [],
        total: String(input).includes("fresh=1") ? 12 : 40,
        next_offset: null,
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

it("counts the list Overdue opens: To Call's late leads, no test lead in it", async () => {
  await draw();
  expect(host.textContent).toBe("40");
  expect(asked).toEqual([
    "/v1/lead-desk/leads?scope=team&due=late&view=to_call&offset=100000",
  ]);
});

it("leaves older leads out in the New layout on a computer, as its lists do", async () => {
  desktopUi.calm = true;
  await draw();
  expect(host.textContent).toBe("12");
  expect(asked).toEqual([
    "/v1/lead-desk/leads?scope=team&due=late&view=to_call&fresh=1&offset=100000",
  ]);
  // Each layout has a number of its own.
  desktopUi.calm = false;
  await draw();
  expect(host.textContent).toBe("40");
});

it("counts your own list, or one seller's, on the lead type named", async () => {
  await draw(true, { who: "mine", side: "inbound" });
  await draw(true, { who: "p-3", side: "all" });
  expect(asked).toEqual([
    "/v1/lead-desk/leads?scope=mine&side=inbound&due=late&view=to_call&offset=100000",
    "/v1/lead-desk/leads?scope=team&owner=p-3&due=late&view=to_call&offset=100000",
  ]);
});

it("asks for nothing where the team's count isn't shown", async () => {
  await draw(false);
  expect(host.textContent).toBe("none");
  expect(asked).toEqual([]);
});

it("reads its number for the new day on a page left open past midnight in India", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(Date.parse("2026-12-23T18:20:00Z"));
    await draw();
    expect(host.textContent).toBe("40");
    // 00:10 in India: whatever draws the page again brings the new number.
    vi.setSystemTime(Date.parse("2026-12-23T18:40:00Z"));
    await draw();
    expect(host.textContent).toBe("40");
    expect(asked).toHaveLength(2);
    await draw();
    expect(asked).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});
