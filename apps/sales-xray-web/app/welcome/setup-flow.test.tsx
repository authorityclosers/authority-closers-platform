// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { takeBlankLeadAsk } from "../leads/leads-client";
import { CHARACTERS_PATH, resetCharactersForTests } from "../people/characters";
import { joinedWith, SetupFlow } from "./setup-flow";
import {
  inviteEmails,
  needsAbout,
  needsSetup,
  readSetupMark,
  roleChoiceOf,
  roleTitle,
  stepsFor,
  suggestedBusinessName,
} from "./setup-state";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// First-run setup (owner, 23 Oct 2026: "not progressive"): one question per
// step, every step skippable, built only from what the app already does.
const PERSON = "6f4b8f9e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
const PERSONAL = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const NEW_ORG = "9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b";
const INVITED_ORG = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
const INVITE = "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f";

const COMPANY = {
  name: "Bright Homes",
  legal_name: "",
  gstin: "",
  address: "",
  industry: "",
  team_size: "",
  website: "",
  city: "",
};
const ORG_SETTINGS = {
  tenant_id: NEW_ORG,
  logo_url: null,
  name: "Bright Homes",
  legal_name: "",
  gstin: "",
  address: "",
  industry: "",
  team_size: "",
  website: "",
  city: "",
};

let root: Root;
let host: HTMLDivElement;
let sent: { method: string; path: string; body?: unknown }[];
let organisations: unknown[];
let invites: unknown[];
let profileExtra: Record<string, unknown>;
/** The faces the server offers for a photo. */
let faces: unknown[];
/** What the server says to an invite it does not send. */
let refusal: (email: string) => Response | null;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

beforeEach(() => {
  sent = [];
  organisations = [];
  invites = [];
  profileExtra = {};
  faces = [
    {
      key: "face-1",
      label: "Face 1",
      kind: "person",
      url: `${CHARACTERS_PATH}/face-1`,
    },
  ];
  resetCharactersForTests();
  refusal = () => null;
  window.localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo, init?: RequestInit) => {
      const path = String(input).split("?")[0];
      const method = init?.method ?? "GET";
      sent.push({
        method,
        path,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (path === "/v1/me/workspaces")
        return json({
          person_id: PERSON,
          session_id: "s",
          selected_tenant_id: PERSONAL,
          workspaces: [],
        });
      if (path === "/v1/me/sales-xray-workspaces")
        return json({
          selected_tenant_id: PERSONAL,
          workspaces: [
            {
              tenant_id: PERSONAL,
              kind: "personal",
              name: "Personal",
              role: null,
              sales_xray_enabled: true,
            },
            ...organisations,
          ],
        });
      if (path === "/v1/me/sales-xray-profile")
        return json({
          name: "asha example",
          email: "asha@bright-homes.example",
          phone_number_e164: null,
          phone_verified: false,
          profile_complete: false,
          revision: 1,
          ...profileExtra,
        });
      if (path === "/v1/me/sales-xray-profile/details" && method === "PUT") {
        profileExtra = {
          ...profileExtra,
          title: JSON.parse(String(init?.body)).title,
          details_revision: 1,
        };
        return json({});
      }
      if (path === "/v1/organisation/settings" && method === "GET")
        return json(ORG_SETTINGS);
      if (path === "/v1/organisation/settings" && method === "PUT")
        return json({ ...ORG_SETTINGS, ...JSON.parse(String(init?.body)) });
      if (path === "/v1/organisation/invites") return json({ invites });
      if (path === "/v1/organisation" && method === "POST")
        return json({ tenant_id: NEW_ORG, name: "Bright Homes" });
      if (path === `/v1/organisation/invites/${INVITE}/accept`)
        return json({
          status: "accepted",
          tenant_id: INVITED_ORG,
          role: "member",
        });
      if (path === "/v1/organisation/members")
        return refusal(JSON.parse(String(init?.body)).email) ?? json({});
      if (path === CHARACTERS_PATH) return json({ characters: faces });
      if (path === "/v1/context")
        return json({ tenant_id: JSON.parse(String(init?.body)).tenant_id });
      if (path === "/v1/lead-desk/journey/templates")
        return json([
          {
            id: "real_estate",
            name: "Real estate",
            blurb: "From enquiry to site visit to booking.",
            icon: "building",
            stages: [],
          },
          {
            id: "simple",
            name: "Any business",
            blurb: "Six stages that suit most teams.",
            icon: "spark",
            stages: [],
          },
        ]);
      if (path === "/v1/lead-desk/journey")
        return json({ version: 0, industry: null, stages: [] });
      if (path === "/v1/lead-desk/journey/template")
        return json({ version: 1, industry: "real_estate", stages: [] });
      return json({}, 404);
    }),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function settle() {
  await act(async () => {
    for (let index = 0; index < 12; index += 1) await Promise.resolve();
  });
}

async function press(name: string) {
  // The last match: a step's own action comes after the choice it names.
  const button = Array.from(host.querySelectorAll("button"))
    .filter((item) => item.textContent?.includes(name))
    .at(-1);
  if (!button) throw new Error(`Missing button: ${name}`);
  await act(async () => button.click());
  await settle();
}

async function type(selector: string, value: string) {
  const field = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    selector,
  )!;
  const prototype =
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
      field,
      value,
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** The phone apps keep these questions; the website asks what a business sells
 *  in its own way (company/company-flow.test.tsx). */
const inThePhoneApp = () => vi.stubGlobal("SXPhone", {});

const heading = () => host.querySelector("h1")?.textContent;
const progress = () =>
  host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow");
const writes = () =>
  sent
    .filter((item) => item.method !== "GET")
    .map((item) => [item.path, item.body]);

it("knows a new account, a business name and invite addresses", () => {
  expect(needsSetup({ organisations: 0, calls: 0 })).toBe(true);
  expect(needsSetup({ organisations: 1, calls: 0 })).toBe(false);
  expect(needsSetup({ organisations: 0, calls: 3 })).toBe(false);
  expect(needsSetup({ organisations: 0, calls: null })).toBe(false);
  expect(suggestedBusinessName("sales@bright-homes.in")).toBe("Bright Homes");
  expect(suggestedBusinessName("someone@gmail.com")).toBe("");
  expect(
    inviteEmails("a@x.example, b@y.example\nnot-an-email a@x.example"),
  ).toEqual({
    valid: ["a@x.example", "b@y.example"],
    invalid: ["not-an-email"],
  });
  // Owner, 10 Dec 2026: role and photo at the first login, on every path.
  expect(stepsFor("business")).toEqual([
    "start",
    "name",
    "business",
    "role",
    "photo",
    "team",
    "first",
  ]);
  expect(stepsFor("solo")).toEqual(["start", "role", "photo", "first"]);
  expect(stepsFor("join")).toEqual(["start", "role", "photo", "first"]);
  expect(stepsFor("about")).toEqual(["role", "photo"]);
});

it("turns a role choice into the job title it saves", () => {
  expect(roleTitle(null, "")).toBeNull();
  expect(roleTitle("Sales manager", "ignored")).toBe("Sales manager");
  expect(roleTitle("other", "  Site   visit lead ")).toBe("Site visit lead");
  expect(roleTitle("other", "   ")).toBeNull();
  expect(roleTitle("other", "x".repeat(120))).toHaveLength(80);
  expect(roleChoiceOf("sales manager")).toEqual({
    choice: "Sales manager",
    written: "",
  });
  expect(roleChoiceOf("Site visit lead")).toEqual({
    choice: "other",
    written: "Site visit lead",
  });
  expect(roleChoiceOf(null)).toEqual({ choice: null, written: "" });
  // Asked only of someone with neither a role nor a photo.
  expect(needsAbout({ title: null, avatarUrl: null })).toBe(true);
  expect(needsAbout({ title: "Telecaller", avatarUrl: null })).toBe(false);
  expect(
    needsAbout({ title: null, avatarUrl: "/v1/people/x/photo?v=12345678" }),
  ).toBe(false);
});

it("sets up a business one question at a time, then adds the first lead", async () => {
  inThePhoneApp();
  const assign = vi
    .spyOn(window.location, "assign")
    .mockImplementation(() => undefined);
  await act(async () => root.render(<SetupFlow />));
  await settle();

  expect(heading()).toBe("How will you use Sales XRay?");
  expect(host.textContent).toContain("Welcome, Asha");
  expect(progress()).toBe("1");
  // Each answer is one tap (22 Dec 2026): no second button to press.
  await press("For my business");

  expect(heading()).toBe("What’s your business called?");
  // A work address suggests the name; nothing is created until asked.
  expect(host.querySelector<HTMLInputElement>("input")?.value).toBe(
    "Bright Homes",
  );
  expect(writes()).toEqual([]);
  await press("Create my business");

  expect(heading()).toBe("What does your business sell?");
  expect(progress()).toBe("3");
  await press("Real estate");

  // Your role (owner, 10 Dec 2026), saved as the profile's job title.
  expect(heading()).toBe("What’s your role at Bright Homes?");
  expect(progress()).toBe("4");
  await press("Sales manager");

  expect(heading()).toBe("Add a photo");
  expect(host.textContent).toContain("Choose a face");
  await press("Skip for now");

  expect(heading()).toBe("Who sells with you?");
  await type(
    "textarea",
    "ravi@bright-homes.example, meera@bright-homes.example",
  );
  await press("Send 2 invites");

  expect(heading()).toBe("Add your first lead");
  expect(host.textContent).toContain(
    "Bright Homes is ready, with you as owner",
  );
  expect(host.textContent).toContain("Lead stages for real estate");
  expect(host.textContent).toContain("2 invites sent");
  // Leads from ads: the apps are one tap away too.
  expect(host.textContent).toContain("Connect ads or WhatsApp");
  await press("Add your first lead");

  expect(writes()).toEqual([
    ["/v1/organisation", { name: "Bright Homes" }],
    ["/v1/context", { tenant_id: NEW_ORG }],
    [
      "/v1/lead-desk/journey/template",
      { expectedVersion: 0, template: "real_estate" },
    ],
    // What it sells, on the company's details too (Settings → Company).
    ["/v1/organisation/settings", { ...COMPANY, industry: "Real estate" }],
    [
      "/v1/me/sales-xray-profile/details",
      {
        handle: null,
        title: "Sales manager",
        team: "",
        expected_revision: 0,
      },
    ],
    [
      "/v1/organisation/members",
      { email: "ravi@bright-homes.example", role: "member" },
    ],
    [
      "/v1/organisation/members",
      { email: "meera@bright-homes.example", role: "member" },
    ],
  ]);
  // Leads opens the empty form once (takeBlankLeadAsk), by a flag, not the address.
  expect(assign).toHaveBeenCalledWith("/leads");
  expect(takeBlankLeadAsk()).toBe(true);
  expect(takeBlankLeadAsk()).toBe(false);
  expect(readSetupMark(PERSON)).toBe("done");
});

/** A new business at its invite step. */
async function atTheTeamStep() {
  inThePhoneApp();
  await act(async () => root.render(<SetupFlow />));
  await settle();
  await press("For my business");
  await press("Create my business");
  await press("Real estate");
  await press("Sales manager");
  await press("Skip for now");
  expect(heading()).toBe("Who sells with you?");
}

it("says the seats are taken, not that an address is wrong", async () => {
  const asked: string[] = [];
  refusal = (email) => {
    asked.push(email);
    return asked.length < 2
      ? null
      : json({ code: "seats_full", detail: "Every seat is taken." }, 409);
  };
  await atTheTeamStep();
  await type(
    "textarea",
    "ravi@bright-homes.example, meera@bright-homes.example, karan@bright-homes.example",
  );
  await press("Send 3 invites");

  expect(heading()).toBe("Who sells with you?");
  expect(host.textContent).toContain(
    "Every seat is taken, so meera@bright-homes.example, karan@bright-homes.example have no invite yet. Invite them from Team when a seat is free.",
  );
  expect(host.textContent).not.toContain("Check the address");
  // The third would be refused the same way: it is not asked.
  expect(asked).toEqual([
    "ravi@bright-homes.example",
    "meera@bright-homes.example",
  ]);
  expect(host.querySelector('[aria-label="Invited"]')?.textContent).toBe(
    "ravi@bright-homes.example",
  );
  // The way on is there.
  await press("Continue");
  expect(heading()).toBe("Add your first lead");
  expect(host.textContent).toContain("1 invite sent");
});

it("gives each refused address its own reason, never the last one's", async () => {
  // The page was opened again: two are invited already, the third finds no seat.
  refusal = (email) =>
    email.startsWith("karan")
      ? json({ code: "seats_full", detail: "Every seat is taken." }, 409)
      : json(
          {
            code: "resource_conflict",
            detail: "A pending invite already exists for this email.",
          },
          409,
        );
  await atTheTeamStep();
  await type(
    "textarea",
    "ravi@bright-homes.example, meera@bright-homes.example, karan@bright-homes.example",
  );
  await press("Send 3 invites");
  const said = host
    .querySelector("textarea")!
    .getAttribute("aria-describedby")!;
  expect(document.getElementById(said)?.textContent).toBe(
    [
      "We couldn’t invite ravi@bright-homes.example, meera@bright-homes.example. A pending invite already exists for this email.",
      "Every seat is taken, so karan@bright-homes.example has no invite yet. Invite them from Team when a seat is free.",
    ].join("\n"),
  );
});

it("gives the server's own reason for any other refused invite", async () => {
  refusal = () =>
    json(
      {
        code: "resource_conflict",
        detail: "A pending invite already exists for this email.",
      },
      409,
    );
  await atTheTeamStep();
  await type("textarea", "ravi@bright-homes.example");
  await press("Send invite");
  expect(host.textContent).toContain(
    "We couldn’t invite ravi@bright-homes.example. A pending invite already exists for this email.",
  );
});

it("tells someone starting with their own calls about the free trial", async () => {
  await act(async () => root.render(<SetupFlow />));
  await settle();
  await press("Just my own calls");
  expect(heading()).toBe("What’s your role?");
  await press("Skip for now");
  expect(heading()).toBe("Add a photo");
  await press("Skip for now");
  expect(heading()).toBe("Analyse your first call");
  // Owner, 25 Nov 2026: "fifteen days or three hours, no card, whichever ends".
  expect(host.textContent).toContain(
    "Free for 15 days or 3 hours of call analysis, whichever ends first. No card needed.",
  );
  expect(host.textContent).not.toMatch(/1 month/i);
});

it("lets every step be skipped, and Skip setup leaves at once", async () => {
  const assign = vi
    .spyOn(window.location, "assign")
    .mockImplementation(() => undefined);
  await act(async () => root.render(<SetupFlow />));
  await settle();
  await press("Skip setup");
  expect(assign).toHaveBeenCalledWith("/dashboard");
  expect(readSetupMark(PERSON)).toBe("skipped");
  expect(writes()).toEqual([]);
});

it("joins an organisation that invited the person, without the owner's steps", async () => {
  invites = [
    {
      invite_id: INVITE,
      tenant_id: INVITED_ORG,
      organisation_name: "Fictional Homes",
      role: "member",
      invited_at: null,
      expires_at: null,
    },
  ];
  await act(async () => root.render(<SetupFlow />));
  await settle();
  // The invite comes first, with what you will be there.
  expect(host.querySelector('[role="group"] button')?.textContent).toBe(
    "Join Fictional HomesFictional Homes invited you as a seller.",
  );
  expect(
    host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuemax"),
  ).toBe("4");
  await press("Join Fictional Homes");
  expect(heading()).toBe("What’s your role at Fictional Homes?");
  await press("Skip for now");
  await press("Skip for now");
  // Which company, and as what; then the leads given to them.
  expect(heading()).toBe("You’re in Fictional Homes");
  expect(host.textContent).toContain("You joined as a seller.");
  expect(host.textContent).toContain("Open my leads");
  expect(writes()).toEqual([
    [`/v1/organisation/invites/${INVITE}/accept`, undefined],
    ["/v1/context", { tenant_id: INVITED_ORG }],
  ]);
});

it("leads someone who joined only to what their role may open", async () => {
  // Finance looks after the plan, a viewer reads: neither has leads to work.
  expect(joinedWith("finance").href).toBe("/settings/plan");
  expect(joinedWith("viewer").href).toBe("/dashboard");
  for (const role of ["admin", "manager", "member"])
    expect(joinedWith(role)).toMatchObject({ href: "/leads", works: true });
  invites = [
    {
      invite_id: INVITE,
      tenant_id: INVITED_ORG,
      organisation_name: "Fictional Homes",
      role: "finance",
      invited_at: null,
      expires_at: null,
    },
  ];
  await act(async () => root.render(<SetupFlow />));
  await settle();
  await press("Join Fictional Homes");
  await press("Skip for now");
  await press("Skip for now");
  expect(host.textContent).toContain("You joined as their finance person.");
  expect(host.textContent).toContain("Open Plan & billing");
  for (const refused of ["Leads", "Add lead", "Analyse a recorded call"])
    expect(host.textContent).not.toContain(refused);
});

it("takes a double tap as one answer, never as the next question's too", async () => {
  inThePhoneApp();
  await act(async () => root.render(<SetupFlow />));
  await settle();
  const second = [...host.querySelectorAll("button")].find((button) =>
    button.textContent?.startsWith("For my business"),
  )!;
  await act(async () => {
    second.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
  });
  expect(heading()).toBe("How will you use Sales XRay?");
  await press("For my business");
  expect(heading()).toBe("What’s your business called?");
});

it("sends someone who already has a business straight home", async () => {
  organisations = [
    {
      tenant_id: NEW_ORG,
      kind: "organisation",
      name: "Bright Homes",
      role: "owner",
      sales_xray_enabled: true,
    },
  ];
  const replace = vi
    .spyOn(window.location, "replace")
    .mockImplementation(() => undefined);
  await act(async () => root.render(<SetupFlow />));
  await settle();
  expect(replace).toHaveBeenCalledWith("/dashboard");
  expect(readSetupMark(PERSON)).toBe("not-needed");
});

// Owner, 25 Oct 2026: a tester got lost between her organisation and her own
// account. Right after a sign-in, two or more workspaces: where to work?
it("asks where to work right after a sign-in, and opens the one picked", async () => {
  organisations = [
    {
      tenant_id: NEW_ORG,
      kind: "organisation",
      name: "Bright Homes",
      role: "owner",
      sales_xray_enabled: true,
    },
  ];
  window.history.replaceState(null, "", "/welcome?pick=1");
  const fetchMock = vi.mocked(fetch);
  const answer = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (input, init) =>
    String(input) === "/v1/me/sales-xray-workspaces/leads"
      ? json({
          workspaces: [
            { tenant_id: NEW_ORG, leads: 383 },
            { tenant_id: PERSONAL, leads: 0 },
          ],
        })
      : answer(input, init),
  );
  const assign = vi
    .spyOn(window.location, "assign")
    .mockImplementation(() => undefined);
  await act(async () => root.render(<SetupFlow />));
  await settle();
  expect(heading()).toBe("Where do you want to work?");
  expect(progress()).toBeUndefined();
  const choices = Array.from(host.querySelectorAll('[role="group"] button'));
  expect(choices.map((item) => item.textContent)).toEqual([
    "Bright HomesOwner · 383 leads",
    "Just my own callsYour own calls and coaching, just for you.",
  ]);
  // Sign-in opened Personal: it is the one marked. One tap opens another.
  expect(choices[1].getAttribute("aria-current")).toBe("true");
  await press("Bright Homes");
  expect(writes()).toEqual([["/v1/context", { tenant_id: NEW_ORG }]]);
  // Never added a role or a photo: those two come next, then Home.
  expect(heading()).toBe("What’s your role at Bright Homes?");
  expect(assign).not.toHaveBeenCalled();
  await press("Skip for now");
  await press("Skip for now");
  expect(assign).toHaveBeenCalledWith("/dashboard");
  expect(readSetupMark(PERSON)).toBe("done");
  window.history.replaceState(null, "", "/");
});

// Owner, 10 Dec 2026: someone already in a business (invited before their
// first sign-in) is asked only their role and photo, once, right after it.
it("asks a member in a business only their role and photo", async () => {
  organisations = [
    {
      tenant_id: INVITED_ORG,
      kind: "organisation",
      name: "Fictional Homes",
      role: "member",
      sales_xray_enabled: true,
    },
  ];
  window.history.replaceState(null, "", "/welcome?about=1");
  const assign = vi
    .spyOn(window.location, "assign")
    .mockImplementation(() => undefined);
  await act(async () => root.render(<SetupFlow />));
  await settle();
  expect(heading()).toBe("What’s your role at Fictional Homes?");
  expect(progress()).toBe("1");
  expect(
    host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuemax"),
  ).toBe("2");
  await press("Something else");
  await press("Save my role");
  expect(host.textContent).toContain("Write your role, or skip for now.");
  await type("input", "Site visit lead");
  await press("Save my role");
  expect(heading()).toBe("Add a photo");
  expect(host.textContent).toContain("Site visit lead");
  await press("Skip for now");
  expect(writes()).toEqual([
    [
      "/v1/me/sales-xray-profile/details",
      {
        handle: null,
        title: "Site visit lead",
        team: "",
        expected_revision: 0,
      },
    ],
  ]);
  expect(assign).toHaveBeenCalledWith("/dashboard");
  expect(readSetupMark(PERSON)).toBe("done");
  window.history.replaceState(null, "", "/");
});

it("leaves a member with a role or photo alone, even when sent to ask", async () => {
  organisations = [
    {
      tenant_id: INVITED_ORG,
      kind: "organisation",
      name: "Fictional Homes",
      role: "member",
      sales_xray_enabled: true,
    },
  ];
  profileExtra = { title: "Telecaller" };
  window.history.replaceState(null, "", "/welcome?about=1");
  const replace = vi
    .spyOn(window.location, "replace")
    .mockImplementation(() => undefined);
  await act(async () => root.render(<SetupFlow />));
  await settle();
  expect(replace).toHaveBeenCalledWith("/dashboard");
  expect(readSetupMark(PERSON)).toBe("not-needed");
  window.history.replaceState(null, "", "/");
});

// The photo step has one clear action, and names a face as Profile does.
it("offers a photo first, a face when there are some, and goes on with a photo", async () => {
  const actions = () =>
    Array.from(host.querySelectorAll("footer button")).map((item) =>
      item.textContent?.trim(),
    );
  await act(async () => root.render(<SetupFlow />));
  await settle();
  await press("Just my own calls");
  await press("Skip for now");
  expect(heading()).toBe("Add a photo");
  expect(actions()).toEqual([
    "Choose a photo",
    "Choose a face",
    "Skip for now",
  ]);

  await act(async () => root.unmount());
  root = createRoot(host);
  window.history.replaceState(null, "");
  resetCharactersForTests();
  faces = [];
  profileExtra = { avatar_url: `/v1/people/${PERSON}/photo?v=12345678` };
  await act(async () => root.render(<SetupFlow />));
  await settle();
  await press("Just my own calls");
  await press("Skip for now");
  expect(actions()).toEqual(["Continue", "Change photo"]);
  await press("Continue");
  expect(heading()).toBe("Analyse your first call");
});

for (const ua of ["Android SalesXrayApp/1.0.218", "iPhone SalesXrayApp/0.3"]) {
  it.each(["/welcome", "/welcome?pick=1"])(
    "opens %s in " + ua,
    async (route) => {
      const { AppSession } = await import("../app-session");
      const { PathnameContext } = await import(
        "next/dist/shared/lib/hooks-client-context.shared-runtime"
      );
      vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua);
      const replace = vi
        .spyOn(window.location, "replace")
        .mockImplementation(() => {});
      const pick = route.includes("pick");
      if (pick)
        organisations = [
          {
            tenant_id: NEW_ORG,
            kind: "organisation",
            name: "Company",
            role: "owner",
            sales_xray_enabled: true,
          },
        ];
      window.history.replaceState(null, "", route);
      try {
        await act(async () =>
          root.render(
            <PathnameContext.Provider value="/welcome">
              <AppSession>
                <SetupFlow />
              </AppSession>
            </PathnameContext.Provider>,
          ),
        );
        await settle();
        expect(replace).not.toHaveBeenCalled();
        expect(heading()).toBe(
          pick ? "Where do you want to work?" : "How will you use Sales XRay?",
        );
      } finally {
        window.history.replaceState(null, "", "/");
        document.documentElement.removeAttribute("data-sx-app");
      }
    },
  );
}
