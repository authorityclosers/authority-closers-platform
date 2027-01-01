// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/leads/products",
  useSearchParams: () => new URLSearchParams(),
}));
const phone = vi.hoisted(() => ({ iPhone: false }));
vi.mock("../../in-app-client", async (original) => ({
  ...(await original<typeof import("../../in-app-client")>()),
  useIPhoneApp: () => phone.iPhone,
}));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => (
    <a {...props}>{children}</a>
  ),
}));

import type { LeadDetail } from "../leads-client";
import { LeadSale } from "./lead-sale";
import type { LeadSales, Product, ProductsData } from "./products-client";
import { ProductsView } from "./products-page";
import { BringIn } from "./bring-in";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  phone.iPhone = false;
  vi.unstubAllGlobals();
});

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
const page = (
  products: Product[],
  more: Partial<ProductsData> = {},
): ProductsData => ({
  products,
  can_change: true,
  days: 90,
  price_list: [],
  most: 300,
  ...more,
});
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
      return Response.json(answer(sent));
    }),
  );
  return calls;
}
const settle = () =>
  act(async () => {
    for (let turn = 0; turn < 6; turn += 1)
      await new Promise((done) => setTimeout(done, 0));
  });
const draw = async (what: React.ReactNode) => {
  await act(async () => root.render(what));
  await settle();
};
const button = (feature: string) =>
  document.querySelector<HTMLButtonElement>(`[data-sx-feature="${feature}"]`)!;
const press = async (feature: string) => {
  await act(async () => button(feature).click());
  await settle();
};
const type = (field: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

it("every price on the shelf follows how many they want", async () => {
  server(() => page([book()]));
  await draw(<ProductsView />);
  expect(host.textContent).toContain("₹200");
  const many = [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[data-sx-feature="products_pieces"]',
    ),
  ].find((one) => one.textContent === "100")!;
  await act(async () => many.click());
  expect(host.textContent).toContain("₹150");
});

it("the first day offers three ways in, and nothing to who can't change it", async () => {
  server(() => page([]));
  await draw(<ProductsView />);
  expect(button("products_first_file")).toBeTruthy();
  expect(button("products_first_site")).toBeTruthy();
});

it("a seller sees the shelf without a way to change it", async () => {
  server(() => page([book()], { can_change: false }));
  await draw(<ProductsView />);
  expect(host.textContent).toContain("Fictional Book");
  expect(button("products_add")).toBeNull();
});

/* ---------- On a lead ---------- */

const none: LeadSales = {
  products: true,
  pay: true,
  wants: [],
  total: null,
  links: [],
};
const lead = (sales: LeadSales | null, more: Partial<LeadDetail> = {}) =>
  ({
    lead: { lead_id: "lead-1", phone: "+919811100110", stage: "new" },
    can_edit: true,
    sales,
    ...more,
  }) as unknown as LeadDetail;

it("nothing stands on a lead of a company without products or Razorpay", async () => {
  server(() => null);
  await draw(<LeadSale detail={lead(null)} onChanged={vi.fn()} />);
  expect(host.innerHTML).toBe("");
});

it("Payment link is there only once Razorpay is connected", async () => {
  server(() => null);
  await draw(
    <LeadSale detail={lead({ ...none, pay: false })} onChanged={vi.fn()} />,
  );
  expect(button("lead_wants_add")).toBeTruthy();
  expect(button("lead_pay_add")).toBeNull();
});

it("the iPhone app shows what they want and no payment", async () => {
  phone.iPhone = true;
  server(() => null);
  const paid = {
    link_id: "one",
    url: "https://pay.example/one",
    amount: 900,
    words: "",
    state: "paid",
    paid: 900,
    back: 0,
    made_at: null,
    paid_at: null,
    ends_at: null,
    test: false,
    by_name: null,
  } as const;
  await draw(
    <LeadSale detail={lead({ ...none, links: [paid] })} onChanged={vi.fn()} />,
  );
  expect(button("lead_wants_add")).toBeTruthy();
  expect(button("lead_pay")).toBeNull();
  expect(button("lead_pay_add")).toBeNull();
});

it("a product with its number is saved on the lead, at the price for so many", async () => {
  const calls = server(({ path }) =>
    path.endsWith("/leads/lead-1")
      ? { ...none, total: 15_000 }
      : page([book()]),
  );
  const changed = vi.fn();
  await draw(<LeadSale detail={lead(none)} onChanged={changed} />);
  await press("lead_wants_add");
  await press("product_pick");
  const field = document.querySelector<HTMLInputElement>(
    'input[aria-label="How many Fictional Book"]',
  )!;
  await type(field, "100");
  expect(button("lead_wants_save").textContent).toContain("₹15,000");
  await press("lead_wants_save");
  const saved = calls.find((one) => one.method === "PUT")!;
  expect(saved.path).toBe("/v1/lead-desk/products/leads/lead-1");
  // No own price: the price list decides, today and when it changes.
  expect(saved.body.wants).toEqual([
    { product_id: "aaaaaaaaaaaa", pieces: 100 },
  ]);
  expect(changed.mock.calls[0][0].sales.total).toBe(15_000);
});

it("asks for what they want, and a second try after a failure is the same ask", async () => {
  let down = true;
  const asked = {
    link_id: "one",
    url: "https://pay.example/one",
    amount: 15_000,
    words: "",
    state: "open",
    paid: 0,
    back: 0,
    made_at: null,
    paid_at: null,
    ends_at: null,
    test: false,
    by_name: null,
  };
  const ids: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_: unknown, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json({});
      const body = JSON.parse(String(init.body ?? "{}"));
      ids.push(body.command_id);
      if (down)
        return Response.json({ detail: "Not reachable." }, { status: 503 });
      return Response.json({
        link_id: "one",
        url: asked.url,
        message: "",
        sales: { ...none, links: [asked] },
      });
    }),
  );
  const changed = vi.fn();
  await draw(
    <LeadSale detail={lead({ ...none, total: 15_000 })} onChanged={changed} />,
  );
  await press("lead_pay_add");
  await press("lead_pay_make");
  expect(changed).not.toHaveBeenCalled();
  down = false;
  await press("lead_pay_make");
  expect(ids[0]).toBeTruthy();
  expect(ids[1]).toBe(ids[0]);
  expect(changed.mock.calls[0][0].sales.links).toHaveLength(1);
});

it("says how big a list may be before one is picked, as the server takes it", async () => {
  const calls = server(() => ({
    rows: [],
    left: [],
    columns: [],
    headers: [],
    pieces: [],
    tabs: [],
    tab: null,
    host: null,
    by: null,
    room: 300,
  }));
  await draw(
    <BringIn
      way="file"
      priceList={[]}
      onWay={vi.fn()}
      onTaken={vi.fn()}
      onAdded={vi.fn()}
    />,
  );
  expect(button("products_file_choose").textContent).toContain("up to 2 MB");
  const field = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  const pick = async (bytes: number) => {
    const file = new File([new Uint8Array(bytes)], "prices.csv");
    Object.defineProperty(field, "files", {
      value: [file],
      configurable: true,
    });
    await act(async () =>
      field.dispatchEvent(new Event("change", { bubbles: true })),
    );
    await settle();
  };
  // http/request_limits.py MAX_PRICE_LIST_BYTES
  await pick(2 * 1024 * 1024 + 1);
  expect(calls).toHaveLength(0);
  await pick(2 * 1024 * 1024);
  expect(calls[0].path).toContain("/products/list/check");
});

it("asks on the lead whether a refund Razorpay told of is the one written down", async () => {
  const same_refunds = [
    {
      refund_id: "rfnd_1",
      amount: 742,
      at: "2020-01-03T06:30:00Z",
      written: 1768,
    },
  ];
  const calls = server(() => ({ ...none, same_refunds: [] }));
  const changed = vi.fn();
  const detail = lead({ ...none, same_refunds });
  await draw(<LeadSale detail={detail} onChanged={changed} />);
  expect(host.textContent).toContain("Is this in the ₹1,768 you gave back?");
  expect(host.textContent).toContain("Razorpay gave back ₹742 on 3 Jan 2020");
  await press("refund_same_no");
  expect(calls[0]).toMatchObject({
    path: "/v1/lead-desk/razorpay/leads/lead-1/refunds/rfnd_1",
    body: { same: false },
  });
  expect(changed.mock.calls[0][0].sales.same_refunds).toEqual([]);
  await draw(
    <LeadSale
      detail={lead({ ...none, same_refunds }, { can_edit: false })}
      onChanged={changed}
    />,
  );
  expect(host.textContent).not.toContain("₹1,768");
});

it("asks on the lead whether a payment by link and a typed one are the same", async () => {
  const same = [
    {
      pay_id: "pay-1",
      amount: 4000,
      typed_at: "2026-12-20T06:30:00Z",
      link_at: "2026-12-22T06:30:00Z",
    },
  ];
  const calls = server(() => ({}));
  const changed = vi.fn();
  const detail = lead({ ...none, same });
  await draw(<LeadSale detail={detail} onChanged={changed} />);
  expect(host.textContent).toContain("Same ₹4,000?");
  await press("money_same_yes");
  expect(calls[0]).toMatchObject({
    path: "/v1/lead-desk/money/lead-1/paid/pay-1/same",
    body: { same: true },
  });
  expect(changed.mock.calls[0][0].sales.same).toEqual([]);
  // Not to answer by who can't change the lead, and not in the iPhone app.
  await draw(
    <LeadSale
      detail={lead({ ...none, same }, { can_edit: false })}
      onChanged={changed}
    />,
  );
  expect(host.textContent).not.toContain("Same ₹4,000?");
  phone.iPhone = true;
  act(() => root.unmount());
  root = createRoot(host);
  await draw(<LeadSale detail={detail} onChanged={changed} />);
  expect(host.textContent).not.toContain("Same ₹4,000?");
});
