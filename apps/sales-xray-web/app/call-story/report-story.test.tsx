import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { takeHandedLead } from "../leads/lead-handoff";
import type { LeadDetail } from "../leads/leads-client";
import { useWaysOn } from "./report-story";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ID = "00000000-0000-4000-8000-000000000011";
const lead = (more: object = {}) =>
  ({
    can_edit: true,
    phone: "+910000000000",
    lead: { lead_id: ID },
    ...more,
  }) as unknown as LeadDetail;

function Ways({ of }: { of: LeadDetail | null }) {
  const { call, whatsapp } = useWaysOn(of);
  return (
    <>
      {whatsapp ? <i /> : null}
      {call ? <a {...call}>Call</a> : null}
    </>
  );
}

it("calls through the lead's page, whose Back comes back here", async () => {
  const push = vi.fn();
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const show = (of: LeadDetail | null) =>
    act(async () =>
      root.render(
        <AppRouterContext.Provider value={{ push } as never}>
          <Ways of={of} />
        </AppRouterContext.Provider>,
      ),
    );
  // Nobody who may not work the lead gets a way to reach it.
  for (const none of [null, lead({ can_edit: false }), lead({ phone: null })]) {
    await show(none);
    expect(box.childElementCount).toBe(0);
  }
  await show(lead());
  const link = box.querySelector("a")!;
  expect(link.getAttribute("href")).toBe(`/leads#lead=${ID}&call=1`);
  await act(async () => link.click());
  expect(push).toHaveBeenCalledWith("/leads");
  expect(takeHandedLead()).toMatchObject({
    leadId: ID,
    call: true,
    back: true,
  });
  await act(async () => root.unmount());
});
