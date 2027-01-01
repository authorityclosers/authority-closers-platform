// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { resetBackCloseForTests } from "../ui/back-close";
import type { LeadDetail, LeadPermit, PermitLine } from "./leads-client";
import { CallsClosedNote } from "./calls-closed-note";
import { NoCalls, PermitRow } from "./permission";
import { PermissionPanel } from "./permission-panel";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const LEAD = "00000000-0000-4000-8000-000000000001";
const line = (more: Partial<PermitLine> = {}): PermitLine => ({
  state: "not_asked",
  how: null,
  said_on: null,
  noted_at: null,
  by: null,
  call_at: null,
  ...more,
});
const permit = (more: Partial<LeadPermit> = {}): LeadPermit => ({
  call: line(),
  whatsapp: line(),
  may_call: true,
  can_note: true,
  ...more,
});
const detail = (one?: LeadPermit) =>
  ({
    lead: { lead_id: LEAD, name: "Asha Fictional" },
    permit: one,
  }) as unknown as LeadDetail;

let host: HTMLDivElement, root: Root;
let sent: { url: string; method: string; body: unknown }[];
let answers: Record<string, unknown>;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  sent = [];
  answers = {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      const path = String(url).replace("/v1/lead-desk", "");
      if (method !== "GET")
        sent.push({
          url: path,
          method,
          body: typeof init.body === "string" ? JSON.parse(init.body) : null,
        });
      const found = answers[`${method} ${path.split("?")[0]}`];
      return new Response(JSON.stringify(found ?? {}), {
        status: found === undefined ? 404 : 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetBackCloseForTests();
  vi.unstubAllGlobals();
});
const press = (feature: string, words?: string) =>
  act(async () => {
    const found = [
      ...document.querySelectorAll<HTMLElement>(
        `[data-sx-feature="${feature}"]`,
      ),
    ].find((one) => !words || one.textContent?.trim() === words);
    expect(found, `${feature} ${words ?? ""}`).toBeTruthy();
    found!.click();
  });
const show = async (one?: LeadPermit, onChanged = vi.fn()) => {
  await act(async () =>
    root.render(<PermitRow detail={detail(one)} onChanged={onChanged} />),
  );
  return onChanged;
};

it("shows nothing where a company doesn't ask before calling", async () => {
  await show(undefined);
  expect(host.innerHTML).toBe("");
});

it("says both answers, and a yes is only kept with where they said it", async () => {
  const next = detail(permit({ call: line({ state: "yes" }) }));
  answers[`POST /leads/${LEAD}/permission`] = next;
  const changed = await show(permit({ whatsapp: line({ state: "asked" }) }));
  expect(host.textContent).toContain("Phone callNot asked");
  expect(host.textContent).toContain("WhatsAppAsked");
  await press("lead_permit_call");
  await press("lead_permit_pick", "Yes");
  await press("lead_permit_save");
  expect(sent).toEqual([]);
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    "Say where they said yes.",
  );
  await press("lead_permit_how", "On Instagram");
  await press("lead_permit_save");
  expect(sent[0]).toMatchObject({
    method: "POST",
    body: { channel: "call", state: "yes", how: "On Instagram", call_at: null },
  });
  expect(changed).toHaveBeenCalledWith(next);
});

it("offers nothing after a stop: it stays", async () => {
  await show(permit({ call: line({ state: "stop" }), may_call: false }));
  await press("lead_permit_call");
  expect(document.querySelector('[data-sx-feature="lead_permit_pick"]')).toBe(
    null,
  );
  expect(document.body.textContent).toContain("Nobody can call them.");
});

it("warns before a stop, and never offers “I asked” over an answer", async () => {
  await show(permit({ call: line({ state: "no" }), may_call: false }));
  await press("lead_permit_call");
  const picks = [
    ...document.querySelectorAll('[data-sx-feature="lead_permit_pick"]'),
  ].map((one) => one.textContent);
  expect(picks).toEqual(["Yes", "Stop"]);
  await press("lead_permit_pick", "Stop");
  expect(document.body.textContent).toContain("You can’t take it back.");
});

it("leaves noting to the lead's owner or a manager", async () => {
  await show(permit({ can_note: false }));
  await press("lead_permit_whatsapp");
  expect(document.querySelector('[data-sx-feature="lead_permit_pick"]')).toBe(
    null,
  );
});

it("says why there is no Call button, and where a new seller goes on", async () => {
  await act(async () =>
    root.render(
      <>
        <NoCalls permit={permit({ call: line({ state: "no" }) })} />
        <CallsClosedNote
          closed={{
            words: "A little more learning first.",
            href: "/ask-dipak?view=train",
            label: "Go on learning",
          }}
        />
      </>,
    ),
  );
  expect(host.textContent).toContain("They said no to calls.");
  expect(host.querySelector('[role="status"]')?.textContent).toContain(
    "A little more learning first.",
  );
  expect(host.querySelector("a")?.textContent).toBe("Go on learning");
  expect(host.querySelector("a")?.getAttribute("href")).toBe(
    "/ask-dipak?view=train",
  );
});

it("the rule is only the owner's to switch on, and unseen by others while off", async () => {
  answers["GET /permission"] = {
    on: false,
    calls: "open",
    can_set: false,
    can_fill: false,
  };
  await act(async () => root.render(<PermissionPanel />));
  expect(host.innerHTML).toBe("");
  await act(async () => root.unmount());
  root = createRoot(host);
  answers["GET /permission"] = {
    on: true,
    calls: "open",
    can_set: true,
    can_fill: true,
  };
  answers["PUT /permission"] = {
    on: true,
    calls: "only_yes",
    can_set: true,
    can_fill: true,
  };
  await act(async () => root.render(<PermissionPanel />));
  await press("permission_calls", "Only yes");
  expect(sent[0].body).toEqual({ calls: "only_yes" });
  expect(
    [...host.querySelectorAll('[data-sx-feature="permission_calls"]')].map(
      (one) => one.getAttribute("aria-pressed"),
    ),
  ).toEqual(["false", "true"]);
});

it("reads a file first and only then puts its answers in", async () => {
  answers["GET /permission"] = {
    on: true,
    calls: "open",
    can_set: true,
    can_fill: true,
  };
  const read = {
    saved: false,
    digest: "d".repeat(64),
    counts: { new: 1, stop: 1 },
    rows: [
      {
        row: 2,
        name: "ravi fictional",
        fate: "stop",
        call: null,
        whatsapp: null,
        note: "They asked to stop: that stays",
      },
      {
        row: 3,
        name: "asha fictional",
        fate: "new",
        call: "yes",
        whatsapp: null,
        note: null,
      },
    ],
  };
  answers["POST /permission/file"] = read;
  await act(async () => root.render(<PermissionPanel />));
  await press("permission_file_open");
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", {
    value: [new File(["Phone,Call permission\n"], "answers.csv")],
  });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(sent[0].url).toBe("/permission/file?file=answers.csv");
  expect(document.body.textContent).toContain("Asha FictionalCall: Yes");
  expect(document.body.textContent).toContain("They asked to stop: that stays");
  answers["POST /permission/file"] = { ...read, saved: true };
  await press("permission_file_save", "Note 1 person");
  expect(sent[1].url).toContain(`digest=${"d".repeat(64)}`);
  expect(sent[1].url).toContain("command_id=");
});
