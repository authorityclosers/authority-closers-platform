// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/leads",
  useSearchParams: () => new URLSearchParams(),
}));
const phone = vi.hoisted(() => ({ iPhone: false }));
vi.mock("../../in-app-client", async (original) => ({
  ...(await original<typeof import("../../in-app-client")>()),
  useIPhoneApp: () => phone.iPhone,
}));
// No browser here: a picture is a size, and a letter is as wide as it is high.
vi.mock("./name-draw", async (original) => {
  const real = await original<typeof import("./name-draw")>();
  return {
    ...real,
    loadPicture: async () => ({ width: 566, height: 800, src: "one" }),
  };
});

// What leaves a lead's page, and what the person is told.
const left = vi.hoisted(() => ({ files: 0, said: [] as string[] }));
vi.mock("./goes", () => ({
  goes: async () => {
    left.files += 1;
    return true;
  },
  keepFile: vi.fn(),
}));
vi.mock("../../notice-center", async (original) => ({
  ...(await original<typeof import("../../notice-center")>()),
  notify: (one: { title?: string; message?: string }) =>
    left.said.push([one.title, one.message].filter(Boolean).join(": ")),
}));

import type { LeadDetail } from "../leads-client";
import { CoverEdit, type CoverDraft } from "./cover-setup";
import { LeadSale } from "./lead-sale";
import type { CoverPicture } from "./name-draw";
import { NameSheet } from "./name-sheet";
import { dayOn } from "./offer-words";
import { OfferSheet } from "./offer-sheet";
import {
  idOf,
  type LeadSales,
  type OfferMade,
  type Product,
} from "./products-client";
import { ProductSheet } from "./product-sheet";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const context = new Proxy(
    {
      measureText: (text: string) => ({
        width: text.length * 10,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: text.length * 50,
        actualBoundingBoxAscent: 70,
        actualBoundingBoxDescent: 20,
      }),
    } as Record<string, unknown>,
    {
      get: (all, key: string) => (key in all ? all[key] : vi.fn()),
      set: () => true,
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    context as never,
  );
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) =>
    done(new Blob(["x".repeat(200)], { type: "image/jpeg" })),
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  phone.iPhone = false;
  left.files = 0;
  left.said = [];
  document.documentElement.lang = "en";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const cover: CoverPicture = {
  cover_id: "c".repeat(12),
  picture: "11111111-1111-4111-8111-111111111111",
  label: "Hindi",
  on: true,
  font: "book",
  colour: "#ffffff",
  align: "center",
  box: [1000, 7800, 8000, 900],
  letters: 30,
  big: 700,
  small: 230,
  logo: null,
  lines: [],
  safe: null,
};
const book = (part: Partial<Product> = {}): Product => ({
  product_id: "aaaaaaaaaaaa",
  name: "Fictional Book",
  prices: [
    { from: 1, price: 200 },
    { from: 100, price: 150 },
  ],
  versions: [],
  stock: null,
  left: null,
  resting: false,
  out: false,
  picture: null,
  link: "",
  code: "",
  group: "",
  words: "",
  usual: false,
  mark: "1",
  asked: 0,
  won: 0,
  money: 0,
  ...part,
});
const offered = book({
  first: 50,
  least: 10,
  last_order: dayOn(20),
  delivery: "2030-02-01",
  languages: ["Hindi", "Marathi"],
  covers: [cover],
});
const made: OfferMade = {
  offer_id: "0".repeat(12),
  product_id: offered.product_id,
  product: offered.name,
  version: null,
  language: "Hindi",
  languages: ["Hindi"],
  buyer: "Fictional Asha",
  company: "Fictional Shop",
  pieces: 10,
  each: 200,
  total: 2000,
  first: 1000,
  includes: "",
  last_order: null,
  delivery: null,
  until: dayOn(5),
  ended: false,
  name_id: null,
  pay_url: null,
  upi: "shop@okaxis",
  payee: "Shop",
  made_at: null,
  by_name: null,
  sent_at: null,
};
const none: LeadSales = {
  products: true,
  pay: false,
  wants: [],
  total: null,
  links: [],
  can_offer: true,
  can_name: true,
  names: [],
  offers: [],
};

type Sent = { path: string; method: string; body: Record<string, unknown> };
function server(answer: (sent: Sent) => unknown) {
  const calls: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const sent = {
        path: String(input).replace(/^https?:\/\/[^/]+/, ""),
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? JSON.parse(init.body) : {},
      };
      calls.push(sent);
      const said = answer(sent);
      return said instanceof Response ? said : Response.json(said);
    }),
  );
  return calls;
}
const shelf = (products: Product[], can_change = true) => ({
  products,
  can_change,
  days: 90,
  price_list: [],
  most: 300,
});
const settle = () =>
  act(async () => {
    for (let turn = 0; turn < 12; turn += 1)
      await new Promise((done) => setTimeout(done, 0));
  });
const draw = async (what: React.ReactNode) => {
  await act(async () => root.render(what));
  await settle();
};
const one = <T extends HTMLElement = HTMLButtonElement>(feature: string) =>
  document.querySelector<T>(`[data-sx-feature="${feature}"]`)!;
const press = async (feature: string) => {
  await act(async () => one(feature).click());
  await settle();
};
const type = async (field: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
};
const lead = (sales: LeadSales, more: Partial<LeadDetail> = {}) =>
  ({
    lead: { lead_id: "lead-1", name: "Fictional Asha", stage: "new" },
    phone: "+919811100110",
    can_edit: true,
    sales,
    ...more,
  }) as unknown as LeadDetail;
const said = () => document.body.textContent ?? "";

it("nobody sees an offer or a name before the company set one up", async () => {
  server(() => null);
  await draw(
    <LeadSale
      detail={lead({ ...none, can_offer: false, can_name: false })}
      onChanged={vi.fn()}
    />,
  );
  expect(one("lead_wants_add")).toBeTruthy();
  expect(one("lead_offer_add")).toBeNull();
  expect(one("lead_name")).toBeNull();
  act(() => root.unmount());
  root = createRoot(host);
  await draw(
    <ProductSheet
      product={book()}
      pieces={1}
      days={90}
      canChange={false}
      onPage={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  expect(said()).not.toMatch(/Smallest order|Order by|Delivery|Now/);
});

it("reckons what to pay now from the price list, and not on the iPhone app", async () => {
  server(() => null);
  const sheet = (
    <ProductSheet
      product={offered}
      pieces={100}
      days={90}
      canChange={false}
      onPage={vi.fn()}
      onClose={vi.fn()}
    />
  );
  await draw(sheet);
  expect(said()).toContain("₹15,000 for 100");
  expect(said()).toContain("Now₹7,500");
  expect(said()).toContain("Smallest order 10");
  expect(said()).toContain("Delivery 1 February");
  act(() => root.unmount());
  root = createRoot(host);
  phone.iPhone = true;
  await draw(sheet);
  expect(said()).toContain("₹15,000 for 100");
  expect(said()).not.toContain("₹7,500");
});

it("types a name, says when it is too long, and sends the picture itself", async () => {
  const calls = server(() => shelf([offered]));
  const onFile = vi.fn();
  await draw(
    <NameSheet
      lead="lead-1"
      buyer="Fictional Asha"
      sales={none}
      open
      onClose={vi.fn()}
      onSales={vi.fn()}
      onFile={onFile}
    />,
  );
  expect(one("lead_name_send").disabled).toBe(false);
  await type(
    one<HTMLInputElement>("lead_name_typed"),
    "Fictional Traders of Nowhere Private Limited",
  );
  expect(said()).toContain("Too long, at most 30 letters");
  expect(one("lead_name_send")).toBeNull();
  expect(one("name_shorter").textContent).toBe("Fictional Traders of Nowhere");
  await press("name_shorter");
  expect(one("lead_name_send").disabled).toBe(false);
  await press("lead_name_send");
  expect(onFile.mock.calls[0][0].type).toBe("image/jpeg");
  // Nothing of the name stands in an address.
  expect(calls.every((call) => !/Fictional/.test(call.path))).toBe(true);
});

it("asks for the buyer's yes before a logo", async () => {
  server(() => shelf([offered]));
  await draw(
    <NameSheet
      lead="lead-1"
      buyer="Fictional Asha"
      sales={none}
      open
      onClose={vi.fn()}
      onSales={vi.fn()}
    />,
  );
  await act(async () =>
    [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[data-sx-feature="lead_name_kind"]',
      ),
    ][1].click(),
  );
  expect(said()).toContain("Do you have the buyer’s yes?");
  expect(said()).toContain("No party symbols.");
  expect(one("lead_name_send")).toBeNull();
});

it("makes an offer in one tap, with no price of its own to say", async () => {
  const calls = server(({ path }) =>
    path.endsWith("/names")
      ? none
      : path.endsWith("/check")
        ? { each: 200, total: 2000, first: 1000 }
        : path.endsWith("/links")
          ? { link_id: "plink_1", url: "x", message: "", sales: none }
          : path.endsWith("/offers")
            ? { offer_id: made.offer_id, sales: { ...none, offers: [made] } }
            : shelf([offered]),
  );
  await draw(
    <OfferSheet
      lead="lead-1"
      buyer="Fictional Asha"
      sales={{ ...none, pay: true }}
      open
      onClose={vi.fn()}
      onSales={vi.fn()}
    />,
  );
  expect(said()).toContain("₹2,000");
  await press("lead_offer_make");
  const sent = calls.filter((call) => call.method === "POST");
  expect(sent.map((call) => call.path.split("/").at(-1))).toEqual([
    "names",
    "check",
    "links",
    "offers",
  ]);
  // The link goes no further than the offer.
  expect(sent[2].body).toMatchObject({ amount: 1000, until: dayOn(7) });
  const { command_id, ...offer } = sent[3].body;
  expect(command_id).toBeTruthy();
  expect(offer).toEqual({
    product_id: offered.product_id,
    pieces: 10,
    language: "Hindi",
    buyer: "Fictional Asha",
    until: dayOn(7),
    name_id: idOf(String(sent[0].body.command_id)),
    link_id: "plink_1",
  });
});

const refuses = (detail: string, status = 409) =>
  Response.json({ detail }, { status });
const sheet = (sales: Partial<LeadSales>, more: object = {}) => (
  <OfferSheet
    lead="lead-1"
    buyer="Fictional Asha"
    phone="+919811100110"
    sales={{ ...none, ...sales }}
    open
    onClose={vi.fn()}
    onSales={vi.fn()}
    {...more}
  />
);

it("an offer carries the picture on the screen, not one saved before", async () => {
  const plain = { ...cover, label: "" };
  const second = { ...plain, cover_id: "d".repeat(12) };
  const names = [
    {
      name_id: "n".repeat(12),
      product_id: offered.product_id,
      product: offered.name,
      label: "",
      text: "Fictional Asha",
      at: null,
      by_name: null,
      used: true,
    },
  ];
  const calls = server(({ path }) =>
    path.endsWith("/check")
      ? { each: 200, total: 2000, first: 1000 }
      : path.endsWith("/names")
        ? { ...none, names }
        : path.endsWith("/offers")
          ? { offer_id: made.offer_id, sales: none }
          : shelf([{ ...offered, covers: [plain, second] }]),
  );
  await draw(sheet({ names }));
  await act(async () =>
    document
      .querySelectorAll<HTMLButtonElement>(
        '[data-sx-feature="lead_offer_cover"]',
      )[1]
      .click(),
  );
  await settle();
  await press("lead_offer_make");
  const saved = calls.find((call) => call.path.endsWith("/names"))!;
  expect(saved.body.cover_id).toBe(second.cover_id);
  expect(calls.at(-1)!.body.name_id).toBe(idOf(String(saved.body.command_id)));
});

it("made again, an offer is of the same type and language", async () => {
  const product = book({
    languages: ["Hindi", "Marathi"],
    versions: [
      { version_id: "v1", name: "Hardcover", price: 320, stock: null },
    ] as unknown as Product["versions"],
  });
  const old = {
    ...made,
    version_id: "v1",
    version: "Hardcover",
    language: "Marathi",
    each: 320,
    total: 3200,
    until: "2020-01-05",
    ended: true,
  };
  const calls = server(({ path }) =>
    path.endsWith("/check")
      ? { each: 320, total: 3200, first: null }
      : path.endsWith("/offers")
        ? { offer_id: made.offer_id, sales: none }
        : shelf([product]),
  );
  await draw(sheet({ offers: [old] }));
  await press("lead_offer_back");
  await press("lead_offer_again");
  expect(said()).toContain("₹3,200");
  await press("lead_offer_make");
  expect(calls.at(-1)!.body).toMatchObject({
    pieces: 10,
    version_id: "v1",
    language: "Marathi",
  });
});

it("a page open since yesterday sends no offer that ended", async () => {
  const calls = server(() => shelf([offered]));
  const now = Date.now();
  await draw(sheet({ offers: [{ ...made, until: dayOn() }] }));
  expect(one("lead_offer_send")).toBeTruthy();
  vi.spyOn(Date, "now").mockReturnValue(now + 86_400_000);
  await press("lead_offer_send");
  expect(left.files).toBe(0);
  expect(calls.some((call) => call.path.endsWith("/sent"))).toBe(false);
  expect(one("lead_offer_again")).toBeTruthy();
});

it("what left is never called not sent", async () => {
  server(({ path }) =>
    path.endsWith("/sent") ? refuses("Try later.", 503) : shelf([offered]),
  );
  await draw(sheet({ offers: [made] }));
  await press("lead_offer_send");
  expect(left.files).toBe(1);
  expect(left.said).toEqual(["Sent, but not noted here: Try later."]);
});

it("a price changed meanwhile makes no link, and stands on the page then", async () => {
  let price = 200;
  const calls = server(({ path, body }) =>
    path.endsWith("/check")
      ? { each: 250, total: 2500, first: 1250 }
      : path.endsWith("/links")
        ? {
            link_id: `plink_${body.amount}`,
            url: "x",
            message: "",
            sales: none,
          }
        : path.endsWith("/offers")
          ? { offer_id: made.offer_id, sales: none }
          : shelf([{ ...offered, covers: [], prices: [{ from: 1, price }] }]),
  );
  await draw(sheet({ pay: true }));
  price = 250;
  await press("lead_offer_make");
  expect(calls.some((call) => call.path.endsWith("/links"))).toBe(false);
  expect(left.said).toEqual([
    "No offer yet: The price changed. Look once more.",
  ]);
  expect(said()).toContain("₹2,500");
  await press("lead_offer_make");
  expect(calls.at(-1)!.body.link_id).toBe("plink_1250");
});

it("ends the link of an offer that was refused, and only then", async () => {
  let answer: () => unknown = () => refuses("Look at it again.");
  let links = 0;
  const calls = server(({ path }) =>
    path.endsWith("/check")
      ? { each: 200, total: 2000, first: 1000 }
      : path.endsWith("/links")
        ? { link_id: `plink_${++links}`, url: "x", message: "", sales: none }
        : path.endsWith("/offers")
          ? answer()
          : path.endsWith("/end")
            ? none
            : shelf([{ ...offered, covers: [] }]),
  );
  const asked = (what: string) =>
    calls.filter((call) => call.path.endsWith(what));
  await draw(sheet({ pay: true }));
  await press("lead_offer_make");
  expect(asked("/end").map((call) => call.path)).toEqual([
    "/v1/lead-desk/razorpay/leads/lead-1/links/plink_1/end",
  ]);
  // An answer that got lost can be an offer that was made: its link stays.
  answer = () => refuses("Try again.", 503);
  await press("lead_offer_make");
  expect(asked("/end")).toHaveLength(1);
  answer = () => ({ offer_id: made.offer_id, sales: none });
  await press("lead_offer_make");
  const [first, second, third] = asked("/links").map(
    (call) => call.body.command_id,
  );
  expect(second).not.toBe(first);
  expect(third).toBe(second);
});

it("takes a buyer's name as long as a lead's can be", async () => {
  server(() => shelf([{ ...offered, covers: [] }]));
  await draw(sheet({}, { buyer: "Fictional ".repeat(20).trim() }));
  expect(one<HTMLInputElement>("lead_offer_buyer").maxLength).toBe(200);
});

it("an offer below the smallest order can't be made", async () => {
  server(() => shelf([offered]));
  await draw(
    <OfferSheet
      lead="lead-1"
      buyer="Fictional Asha"
      sales={none}
      open
      onClose={vi.fn()}
      onSales={vi.fn()}
    />,
  );
  expect(one("lead_offer_make").disabled).toBe(false);
  await type(one<HTMLInputElement>("lead_offer_pieces_typed"), "9");
  expect(one("lead_offer_make").disabled).toBe(true);
});

it("a made offer goes into the chat as a PDF with its words", async () => {
  server(() => shelf([offered]));
  const onFile = vi.fn();
  await draw(
    <OfferSheet
      lead="lead-1"
      buyer="Fictional Asha"
      sales={{ ...none, offers: [made] }}
      open
      onClose={vi.fn()}
      onSales={vi.fn()}
      onFile={onFile}
    />,
  );
  await press("lead_offer_send");
  const [file, words, id] = onFile.mock.calls[0];
  expect([file.type, file.name, id]).toEqual([
    "application/pdf",
    "Offer Fictional Book.pdf",
    made.offer_id,
  ]);
  expect(words).toContain("Pay ₹1,000 to shop@okaxis (Shop)");
});

it("the iPhone app's offer says nothing of paying", async () => {
  phone.iPhone = true;
  server(() => shelf([offered]));
  const onFile = vi.fn();
  await draw(
    <OfferSheet
      lead="lead-1"
      buyer="Fictional Asha"
      sales={{ ...none, offers: [made] }}
      open
      onClose={vi.fn()}
      onSales={vi.fn()}
      onFile={onFile}
    />,
  );
  await press("lead_offer_send");
  expect(onFile.mock.calls[0][1]).not.toMatch(/pay|okaxis|1,000/i);
});

it("after its last day an offer says so and is made anew, in their language", async () => {
  document.documentElement.lang = "mr";
  server(() => shelf([offered]));
  const old = { ...made, until: "2020-01-05", ended: true };
  await draw(
    <LeadSale detail={lead({ ...none, offers: [old] })} onChanged={vi.fn()} />,
  );
  expect(host.textContent).toContain("5 जानेवारी रोजी संपली");
  await press("lead_offer");
  expect(one("lead_offer_send")).toBeNull();
});

it("sets the place by drag and by key, and saves the whole of it", async () => {
  const calls = server(() => shelf([offered]));
  const { cover_id, ...parts } = cover;
  const draft: CoverDraft = { id: cover_id, parts, src: "one", fresh: true };
  const onDone = vi.fn();
  await draw(
    <CoverEdit
      product={offered}
      draft={draft}
      onPage={vi.fn()}
      onDone={onDone}
    />,
  );
  const place = one<HTMLDivElement>("product_cover_place");
  const layer = place.parentElement!;
  vi.spyOn(layer, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    width: 100,
    height: 100,
  } as DOMRect);
  const point = (kind: string, x: number, y: number) =>
    act(async () => {
      layer.dispatchEvent(
        Object.assign(new Event(kind, { bubbles: true }), {
          clientX: x,
          clientY: y,
          pointerId: 1,
          button: 0,
        }),
      );
    });
  // Drawn from the lower right to the upper left, and past the picture's side.
  await point("pointerdown", 80, 60);
  await point("pointermove", -20, 40);
  await point("pointerup", -20, 40);
  expect(place.style.cssText).toMatch(
    /left: 0%; top: 40%; width: 80%; height: 20%/,
  );
  await act(async () =>
    place.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    ),
  );
  await press("product_cover_more");
  await press("product_cover_line_add");
  await press("product_cover_save");
  const put = calls.find((call) => call.method === "PUT")!;
  expect(put.path).toContain(`/covers/${cover_id}`);
  expect(put.body).toMatchObject({
    box: [0, 4100, 8000, 2000],
    letters: 30,
    lines: [{ text: "With best wishes" }],
  });
  expect(onDone).toHaveBeenCalled();
});
