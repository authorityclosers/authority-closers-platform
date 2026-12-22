import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { resetHomeReads } from "./home-load";
import { useOverdue } from "./overdue";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let asked: string[];

function Count({ team }: { team: boolean }) {
  return <p>{useOverdue(team) ?? "none"}</p>;
}
const draw = async (team = true) => {
  await act(async () => root.render(<Count team={team} />));
  await act(async () => new Promise((done) => setTimeout(done, 0)));
};

beforeEach(() => {
  asked = [];
  resetHomeReads();
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input) => {
      asked.push(String(input));
      return Response.json({
        leads: [],
        total: 40,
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

it("asks for nothing where the team's count isn't shown", async () => {
  await draw(false);
  expect(host.textContent).toBe("none");
  expect(asked).toEqual([]);
});
