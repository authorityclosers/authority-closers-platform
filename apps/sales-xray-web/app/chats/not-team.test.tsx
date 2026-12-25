import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const told = vi.hoisted(() => vi.fn());
vi.mock("../notice-center", () => ({ notify: told }));

import { NotTeam } from "./not-team";

const NUMBER = "33333333-3333-4333-8333-333333333333";
const LEAD = "11111111-1111-4111-8111-111111111111";
const to = {
  channel: "whatsapp" as const,
  leadId: null,
  accountId: NUMBER,
  waId: "919010000022",
};
let root: Root;
let host: HTMLDivElement;
let asked: { url: string; body: { commandId: string } }[];
let refuse: boolean;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  asked = [];
  refuse = false;
  told.mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      asked.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(
        JSON.stringify(
          refuse
            ? { detail: "Only owners and admins can make this chat a lead." }
            : { leadId: LEAD },
        ),
        { status: refuse ? 403 : 200 },
      );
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

const press = (feature: string) =>
  act(async () =>
    document
      .querySelector<HTMLButtonElement>(`[data-sx-feature="${feature}"]`)!
      .click(),
  );

it("makes the chat a lead's from its own menu, one lead for two tries", async () => {
  const made = vi.fn();
  await act(async () => root.render(<NotTeam to={to} onMade={made} />));
  await press("chats_thread_menu");
  expect(document.body.textContent).toContain("Not team: treat as a lead");
  expect(asked).toEqual([]);
  refuse = true;
  await press("chats_not_team_make_lead");
  expect(made).not.toHaveBeenCalled();
  expect(told.mock.calls[0]![0]).toMatchObject({
    title: "Not changed",
    message: "Only owners and admins can make this chat a lead.",
  });
  refuse = false;
  await press("chats_not_team_make_lead");
  expect(made).toHaveBeenCalledExactlyOnceWith(LEAD);
  expect(asked[1]!.url).toContain(`/whatsapp/chats/${NUMBER}/${to.waId}/lead`);
  expect(asked[1]!.body.commandId).toBe(asked[0]!.body.commandId);
});
