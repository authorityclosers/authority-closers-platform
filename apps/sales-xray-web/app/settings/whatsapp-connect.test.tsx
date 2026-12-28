// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({
  trips: [] as string[],
  app: false,
  started: [] as string[],
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props} href={href} />
  ),
}));
vi.mock("../ui/desk", () => ({ useDesk: () => false }));
vi.mock("../sign-in-connect", () => ({
  goToProvider: (url: string) => seen.trips.push(url),
}));
vi.mock("../report-entities", () => ({ BrandMark: () => null }));
vi.mock("../leads/native-phone", () => ({ inPhoneApp: () => seen.app }));
vi.mock("../leads/app-connect", () => ({
  useAppConnect: () => () => undefined,
  startConnect: async (_provider: string, start: string) => {
    seen.started.push(start);
    return { result: "update_app", message: "Update the Sales XRay app." };
  },
}));

import { WhatsAppConnect } from "./whatsapp-connect";
import {
  readTrip,
  stopOf,
  tripSearch,
  type SetupNumber,
  type SetupStep,
  type Way,
} from "./whatsapp-connect-client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ID = "6b7c0f4e-0000-4000-8000-000000000001";
const way = (key: string, change: Partial<Way> = {}): Way => ({
  key,
  title: `Title of ${key}`,
  why: `Why ${key}.`,
  fix: `Fix ${key}.`,
  do: "connect",
  action: "Connect again",
  ...change,
});
const PAYMENT = way("payment", {
  do: "open",
  action: "Open billing",
  url: "https://business.facebook.com/billing_hub",
});
const TITLES = {
  number: "Number ready",
  messages: "Messages come to Chats",
  templates: "Ready messages",
  payment: "Payment",
};
type State = SetupStep["state"];
const number = (
  states: [State, State, State, State],
  change: Partial<SetupNumber> = {},
  ways: Partial<Record<SetupStep["key"], Way>> = {},
): SetupNumber => ({
  id: ID,
  displayNumber: "+91 90000 00000",
  verifiedName: "Fictional Homes",
  onApp: false,
  ready: states[0] === "done" && states[1] === "done",
  nextIn: states.includes("now") ? 0 : null,
  steps: (["number", "messages", "templates", "payment"] as const).map(
    (key, index) => ({
      key,
      title: TITLES[key],
      state: states[index],
      words: "",
      way: ways[key] ?? null,
    }),
  ),
  hello:
    states[0] === "done" && states[1] === "done"
      ? {
          link: "https://wa.me/919000000000?text=Hi%2C%20test%204821",
          state: "none",
          words: "",
        }
      : null,
  ...change,
});

let host: HTMLElement;
let root: Root;
let open: boolean;
let numbers: SetupNumber[];
let answers: (SetupNumber | number)[];
let sent: unknown[];
let reads: number;
let status: number;

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(seen, { trips: [], app: false, started: [] });
  Object.assign(globalThis, {});
  open = true;
  numbers = [];
  answers = [];
  sent = [];
  reads = 0;
  status = 200;
  window.history.replaceState(null, "", "/settings/apps/whatsapp/connect");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      if (init.method !== "POST") {
        reads += 1;
        return status === 200
          ? Response.json({
              open,
              numbers,
              refusals: [
                way("ordinary"),
                way("ours", { do: "ask", action: "Ask us" }),
              ],
              others: [way("page")],
            })
          : Response.json({ detail: "No." }, { status });
      }
      expect(url).toContain(`/whatsapp/numbers/${ID}/setup`);
      sent.push(JSON.parse(String(init.body)));
      const answer = answers.shift() ?? 503;
      if (typeof answer === "number")
        return Response.json({ detail: "Try again." }, { status: answer });
      numbers = [answer];
      return Response.json(answer);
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
  vi.useRealTimers();
});

const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const show = async () => {
  await act(async () => root.render(<WhatsAppConnect />));
  await wait(0);
};
const button = (text: string) =>
  [...host.querySelectorAll("button")].find((item) =>
    item.textContent?.includes(text),
  );
const link = (text: string) =>
  [...host.querySelectorAll("a")].find((item) =>
    item.textContent?.includes(text),
  );
const tap = (element: Element | undefined) =>
  act(async () => {
    (element as HTMLElement).click();
  });
const filled = () =>
  [...host.querySelectorAll("a, button")]
    .filter((item) => /primary/.test(item.className))
    .map((item) => item.textContent);
const back = () =>
  act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
  });

it("says what happens and what to have ready, then one button leads to Meta", async () => {
  await show();
  expect(host.textContent).toContain("Sign in to Facebook");
  expect(host.textContent).toContain("Meta gives a code to scan");
  expect(filled()).toEqual(["Connect with Meta"]);
  await tap(button("Connect with Meta"));
  // The number stays on the phone's Business app.
  expect(seen.trips).toEqual(["/v1/lead-desk/whatsapp/start?business_app=1"]);
});

it("takes a new number the other way", async () => {
  await show();
  await tap(button("A new number"));
  await tap(button("Connect with Meta"));
  expect(seen.trips).toEqual(["/v1/lead-desk/whatsapp/start"]);
});

it("opens Meta in the phone's browser from the phone app, and says when it can't", async () => {
  seen.app = true;
  await show();
  await tap(button("Connect with Meta"));
  await wait(0);
  expect(seen.started).toEqual(["/v1/lead-desk/whatsapp/start?business_app=1"]);
  expect(seen.trips).toEqual([]);
  expect(host.textContent).toContain("Update the Sales XRay app.");
  expect(button("Connect with Meta")?.disabled).toBe(false);
});

it("offers to do it together while companies can't connect by themselves", async () => {
  open = false;
  await show();
  expect(button("Connect with Meta")).toBeUndefined();
  expect(filled()).toEqual(["Ask us"]);
});

it("does every step by itself after Meta, then offers the first message", async () => {
  numbers = [number(["now", "wait", "wait", "wait"])];
  answers = [
    number(["done", "now", "wait", "wait"]),
    number(["done", "done", "now", "wait"]),
    number(["done", "done", "done", "now"]),
    number(["done", "done", "done", "done"]),
  ];
  window.history.replaceState(null, "", "?connected=whatsapp");
  await show();
  expect(window.location.search).toBe("");
  expect(host.textContent).toContain("If you leave, it goes on by itself.");
  for (let turn = 0; turn < 6; turn += 1) await wait(700);
  expect(sent).toEqual([{}, {}, {}, {}]);
  expect(filled()).toEqual(["Say hi from my WhatsApp"]);
  expect(link("Say hi")?.getAttribute("href")).toContain("wa.me/919000000000");
  // Nothing more is asked once it is done.
  await wait(60_000);
  expect(sent).toHaveLength(4);
});

it("follows the first message until the answer is on the phone", async () => {
  const done: [State, State, State, State] = ["done", "done", "done", "done"];
  numbers = [number(done)];
  await show();
  const before = reads;
  await wait(10_000);
  expect(reads).toBe(before);
  await tap(link("Say hi"));
  numbers = [
    number(done, {
      hello: { link: null, state: "delivered", words: "It works both ways." },
    }),
  ];
  await wait(3000);
  expect(host.textContent).toContain("It works both ways.");
  expect(link("Open Chats")?.getAttribute("href")).toBe("/chats");
  const after = reads;
  await wait(20_000);
  expect(reads).toBe(after);
});

it("goes on where it was when the phone wakes up", async () => {
  numbers = [number(["now", "wait", "wait", "wait"])];
  await show();
  // The server went on alone meanwhile.
  numbers = [number(["done", "done", "done", "done"])];
  await back();
  expect(host.textContent).toContain("Connected");
  await wait(60_000);
  expect(sent).toEqual([]);
});

it("keeps trying over a lost connection, more slowly each time", async () => {
  numbers = [number(["now", "wait", "wait", "wait"])];
  answers = [503, 503, number(["done", "done", "done", "done"])];
  await show();
  await wait(600);
  expect(sent).toHaveLength(1);
  expect(host.querySelector('[role="alert"]')).toBeTruthy();
  await wait(3900);
  expect(sent).toHaveLength(1);
  await wait(200);
  expect(sent).toHaveLength(2);
  await wait(8000);
  expect(sent).toHaveLength(3);
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it("asks for the number's PIN and sends only six digits", async () => {
  const pin = way("pin", { do: "pin", action: "Go on" });
  numbers = [number(["stuck", "done", "done", "wait"], {}, { number: pin })];
  answers = [number(["done", "done", "done", "done"])];
  await show();
  expect(host.textContent).toContain("Why pin.");
  expect(button("Go on")?.disabled).toBe(true);
  const field = host.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(field, "27 18-28");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(field.value).toBe("271828");
  await tap(button("Go on"));
  await wait(0);
  expect(sent).toEqual([{ pin: "271828" }]);
  expect(host.textContent).not.toContain("Why pin.");
});

it("looks again by itself when they come back from Meta's billing page", async () => {
  const ways = { payment: PAYMENT };
  numbers = [number(["done", "done", "done", "stuck"], {}, ways)];
  answers = [number(["done", "done", "done", "done"])];
  await show();
  // Messages already work: saying hi stays the filled button.
  expect(filled()).toEqual(["Say hi from my WhatsApp"]);
  expect(host.textContent).toContain("Connected. One thing is left.");
  await back();
  expect(sent).toEqual([]);
  await tap(link("Open billing"));
  await back();
  expect(sent).toEqual([{ again: "payment" }]);
  expect(link("Open billing")).toBeUndefined();
});

it.each([
  ["again", "Try again", [{ again: "number" }], []],
  ["connect", "Connect again", [], ["/v1/lead-desk/whatsapp/start"]],
] as const)(
  "has one way on when a step stops: %s",
  async (doing, action, asks, trips) => {
    const stop = way("stop", { do: doing, action });
    numbers = [number(["stuck", "done", "done", "wait"], {}, { number: stop })];
    await show();
    expect(filled()).toEqual([action]);
    await tap(button(action));
    expect(sent).toEqual(asks);
    expect(seen.trips).toEqual(trips);
  },
);

it("says when a wait ends, and leaves it to the server", async () => {
  const stop = way("tries", { do: "wait", action: "Try again" });
  const waits = number(["stuck", "done", "done", "wait"], { nextIn: 259_000 });
  waits.steps[0].way = stop;
  waits.steps[0].until = "2027-01-15T10:00:00Z";
  numbers = [waits];
  await show();
  expect(host.textContent).toContain("Next try:");
  expect(host.textContent).toContain("WhatsApp asks to wait.");
  await wait(600_000);
  expect(sent).toEqual([]);
});

it("says what Meta refused, with the one way on", async () => {
  window.history.replaceState(null, "", "?connect_error=failed&why=ordinary");
  await show();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "Title of ordinary",
  );
  expect(filled()).toEqual(["Connect again"]);
  expect(window.location.search).toBe("");
});

it("says a rarer refusal too, without listing it", async () => {
  window.history.replaceState(null, "", "?connect_error=failed&why=page");
  await show();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "Title of page",
  );
  await tap(button("Did Meta show a message?"));
  expect(button("Title of page")).toBeUndefined();
});

it("asks us first when it is ours to fix", async () => {
  window.history.replaceState(null, "", "?connect_error=failed&why=ours");
  await show();
  expect(filled()).toEqual(["Ask us"]);
});

it("finds what Meta showed only in its own window", async () => {
  await show();
  await tap(button("Did Meta show a message?"));
  expect(button("Title of ordinary")).toBeTruthy();
});

it("knows every way a trip can end", () => {
  for (const [result, title] of [
    ["cancelled", "You stopped before the end"],
    ["taken", "The number is in use here"],
    ["nonumbers", "No number came with it"],
    ["failed", "It didn’t work this time"],
    ["<odd>", "It didn’t work this time"],
    ["ordinary", "Title of ordinary"],
  ])
    expect(stopOf(readTrip(tripSearch(result)), [way("ordinary")])?.title).toBe(
      title,
    );
  expect(stopOf(readTrip(tripSearch("connected")), [])).toBeNull();
  expect(readTrip("?x=1")).toBeNull();
});

it("tells someone who can't connect apps whom to ask", async () => {
  status = 403;
  await show();
  expect(host.textContent).toContain("Owners and admins connect apps");
});

it("keeps numbers from before there were steps, and adds another", async () => {
  numbers = [
    number(["done", "done", "done", "done"], { steps: [], hello: null }),
  ];
  await show();
  expect(host.textContent).toContain("Connected");
  await tap(button("Connect another number"));
  expect(button("Connect with Meta")).toBeTruthy();
  await tap(button("+91 90000 00000"));
  expect(link("Open Chats")).toBeTruthy();
});
