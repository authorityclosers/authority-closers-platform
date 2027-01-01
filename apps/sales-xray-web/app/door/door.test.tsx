// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { WorkspaceAccessContext } from "../workspace-access";
import { WorkspaceNoAccess } from "../workspace-no-access";
import { DoorAccount } from "./account";
import { Door, DoorMain, DoorPlace } from "./door";
import { NoCompany } from "./no-company";
import {
  orderPlaces,
  placeWords,
  WhereToWork,
  type Place,
} from "./where-to-work";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// The scene has its own tests; here only what it is told.
const model = vi.hoisted(() => ({ shown: {} as Record<string, unknown> }));
vi.mock("../welcome/model/model-world", () => ({
  ModelWorld: (props: Record<string, unknown>) => {
    model.shown = props;
    return null;
  },
}));

let host: HTMLDivElement;
let root: Root;
let answers: Record<string, () => Response>;
let sent: { path: string; body: unknown }[];

beforeEach(() => {
  answers = {};
  sent = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      if (init?.method === "POST")
        sent.push({ path, body: JSON.parse(String(init.body ?? "null")) });
      return answers[path]?.() ?? Response.json({}, { status: 404 });
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function show(node: ReactNode) {
  await act(async () => root.render(node));
  await act(async () => {});
}
const key = (text: string) =>
  [...document.querySelectorAll<HTMLElement>("button, a")].find(
    (item) =>
      item.textContent === text || item.getAttribute("aria-label") === text,
  );
const tap = (text: string) =>
  act(async () => {
    key(text)!.click();
    for (let at = 0; at < 6; at += 1) await Promise.resolve();
  });
const title = () => host.querySelector("h1")?.textContent;

const own: Place = {
  tenant_id: "own",
  kind: "personal",
  name: "Personal",
  role: null,
};
const company = (name: string, role: string | null = "member"): Place => ({
  tenant_id: name,
  kind: "organisation",
  name,
  role,
});
const person = { name: "Asha Rao", email: "asha@example.test" };

it("says a fault in the line's place, so nothing below it moves", async () => {
  await show(<Door screen="a" title="Title" line="The line." />);
  expect(host.textContent).toContain("The line.");
  await show(<Door screen="a" title="Title" line="The line." fault="Wrong." />);
  expect(host.textContent).not.toContain("The line.");
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("Wrong.");
});

it("moves the focus to the title of a new step, and not on the first page", async () => {
  await show(<Door screen="a" title="One" />);
  expect(document.activeElement).not.toBe(host.querySelector("h1"));
  await show(<Door screen="b" title="Two" />);
  expect(document.activeElement).toBe(host.querySelector("h1"));
});

it("always shows the picture standing still", async () => {
  await show(<Door screen="a" title="One" />);
  expect(model.shown).toMatchObject({ still: true, flag: -1 });
});

it("keeps the main button's words while it works", async () => {
  await show(
    <DoorMain data-sx-feature="test" busy>
      Sign in
    </DoorMain>,
  );
  const button = host.querySelector("button")!;
  expect(button.textContent).toBe("Sign in");
  expect(button.disabled).toBe(true);
  expect(button.getAttribute("aria-busy")).toBe("true");
});

it("takes no more taps on a place that was refused, and one of a double tap", async () => {
  const picked = vi.fn();
  await show(
    <DoorPlace
      data-sx-feature="test"
      name="A"
      state="refused"
      onPick={picked}
    />,
  );
  await act(async () => host.querySelector("button")!.click());
  expect(picked).not.toHaveBeenCalled();
  await show(<DoorPlace data-sx-feature="test" name="A" onPick={picked} />);
  await act(async () => {
    for (const detail of [1, 2])
      host
        .querySelector("button")!
        .dispatchEvent(new MouseEvent("click", { bubbles: true, detail }));
  });
  expect(picked).toHaveBeenCalledOnce();
});

it("puts the company of this session first, then those with most leads", () => {
  const places = [own, company("Zeal"), company("Aarav"), company("Tara")];
  const names = (leads: Record<string, number> | null, selected?: string) =>
    orderPlaces(places, leads, selected).map((place) => place.name);
  expect(names(null)).toEqual(["Aarav", "Tara", "Zeal"]);
  expect(names({ Tara: 5 })).toEqual(["Tara", "Aarav", "Zeal"]);
  expect(names({ Tara: 5 }, "Zeal")).toEqual(["Zeal", "Tara", "Aarav"]);
  expect(placeWords(company("Tara", "owner"), { Tara: 1 })).toBe(
    "Owner, 1 lead",
  );
  expect(placeWords(company("Tara", null), null)).toBeNull();
});

it("searches the companies from nine on, and hides none of them", async () => {
  const picked = vi.fn();
  const page = (count: number) => (
    <WhereToWork
      places={[
        ...Array.from({ length: count }, (_, at) => company(`Company ${at}`)),
        own,
      ]}
      person={person}
      features={{ pick: "test" }}
      onPick={picked}
    />
  );
  await show(page(8));
  expect(host.querySelector('[type="search"]')).toBeNull();
  await show(page(9));
  expect(host.querySelectorAll("li")).toHaveLength(9);
  const field = host.querySelector<HTMLInputElement>('[type="search"]')!;
  const type = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await type("any 7");
  expect(host.querySelectorAll("li")).toHaveLength(1);
  await type("nobody");
  expect(host.textContent).toContain("No company with this name");
  await tap("Just my own calls");
  expect(picked).toHaveBeenCalledExactlyOnceWith("own");
});

it("keeps another account and Delete account behind the face", async () => {
  await show(<DoorAccount person={person} />);
  await tap("Asha Rao, account");
  expect(key("Use another account")).toBeDefined();
  expect(key("Delete account")?.getAttribute("href")).toBe("/data-deletion");
});

const sales = (place: Place, on: boolean) => ({
  tenant_id: place.tenant_id,
  name: place.name,
  kind: place.kind!,
  role: place.role as "member" | null,
  sales_xray_enabled: on,
});
async function off(...others: Place[]) {
  const here = company("Neelmoti Homes");
  await show(
    <WorkspaceAccessContext.Provider
      value={{
        status: "ready",
        authenticated: true,
        context: { personId: "p", sessionId: "s", tenantId: here.tenant_id },
        workspaces: [
          sales(here, false),
          ...others.map((place) => sales(place, true)),
        ],
        retry: () => {},
      }}
    >
      <WorkspaceNoAccess workspace={here.name} />
    </WorkspaceAccessContext.Provider>,
  );
}

it("names the company that is off and opens what is still open", async () => {
  const assign = vi
    .spyOn(window.location, "assign")
    .mockImplementation(() => undefined);
  await off(own, company("Sagar Solar"));
  expect(title()).toBe("Sales XRay is off at Neelmoti Homes");
  // Refused: said on the line, and nothing opens.
  answers["/v1/context"] = () => Response.json({}, { status: 403 });
  await tap("Open my own calls");
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "Your own calls did not open.",
  );
  expect(assign).not.toHaveBeenCalled();
  await tap("Another company");
  expect(title()).toBe("Where do you want to work?");
  // The one that is off is no way out of here.
  expect(host.textContent).not.toContain("Neelmoti Homes");
  answers["/v1/context"] = () => Response.json({ tenant_id: "Sagar Solar" });
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[data-tenant-id="Sagar Solar"]')!
      .click(),
  );
  await act(async () => {});
  expect(sent.at(-1)?.body).toEqual({ tenant_id: "Sagar Solar" });
  expect(assign).toHaveBeenCalledExactlyOnceWith("/dashboard");
});

it("offers another account where nothing else is open", async () => {
  await off();
  expect(key("Open my own calls")).toBeUndefined();
  expect(key("Another company")).toBeUndefined();
  expect(key("Use another account")).toBeDefined();
});

it("leads someone without a company to the set-up, or to their invitation", async () => {
  const assign = vi
    .spyOn(window.location, "assign")
    .mockImplementation(() => undefined);
  const replace = vi
    .spyOn(window.location, "replace")
    .mockImplementation(() => undefined);
  await show(<NoCompany main empty onRetry={() => {}} />);
  expect(title()).toBe("No company here yet");
  await tap("Set up my business");
  expect(assign).toHaveBeenCalledExactlyOnceWith("/welcome");
  expect(replace).not.toHaveBeenCalled();

  await act(async () => root.unmount());
  root = createRoot(host);
  answers["/v1/organisation/invites"] = () =>
    Response.json({
      invites: [
        {
          invite_id: "00000000-0000-4000-8000-000000000002",
          tenant_id: "00000000-0000-4000-8000-000000000003",
          organisation_name: "Neelmoti Homes",
          role: "member",
          invited_at: null,
          expires_at: null,
        },
      ],
    });
  await show(<NoCompany main empty onRetry={() => {}} />);
  await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("/welcome"));
});

it("asks again when the server did not say", async () => {
  const again = vi.fn();
  await show(<NoCompany main empty={false} onRetry={again} />);
  expect(title()).toBe("No connection");
  await tap("Try again");
  expect(again).toHaveBeenCalledOnce();
});

it("takes the second tap of a double tap as no answer", async () => {
  const act1 = vi.fn();
  await show(
    <DoorMain data-sx-feature="test" onClick={act1}>
      Next
    </DoorMain>,
  );
  for (const detail of [1, 2])
    await act(async () => {
      key("Next")!.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, detail }),
      );
    });
  expect(act1).toHaveBeenCalledOnce();
});

it("says why the team that waits could not be joined, and leads back", async () => {
  const back = vi.fn();
  await show(
    <WhereToWork
      places={[company("Neelmoti Homes"), company("Sagar Solar")]}
      person={person}
      invite={{ company: "Tara Clinics", onJoin: () => {} }}
      fault="Every seat is taken."
      onBack={back}
      features={{ pick: "test", join: "test" }}
      onPick={() => {}}
    />,
  );
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "Every seat is taken.",
  );
  await tap("Back");
  expect(back).toHaveBeenCalledOnce();
});
