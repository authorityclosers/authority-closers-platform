import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { PageHeader } from "../ui/kit";
import { PhoneLead } from "./phone-lead";
import { usePhoneHead } from "./phone-head";
import { resetStepsForTests } from "./step-back";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const router = { replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() };
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  resetStepsForTests();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

const lead = (
  path: string,
  page: ReactNode = null,
  more: Partial<ComponentProps<typeof PhoneLead>> = {},
) => (
  <AppRouterContext value={router as never}>
    <PathnameContext value={path}>
      <PhoneLead path={path} settled title="From the shell" {...more}>
        <b>Workspace</b>
      </PhoneLead>
      {page}
    </PathnameContext>
  </AppRouterContext>
);
const show = (node: ReactNode) => act(async () => root.render(node));
const name = () => host.querySelector("[data-phone-title]")?.textContent;
const back = () =>
  host.querySelector<HTMLAnchorElement>(
    'a[data-phone-back][aria-label="Back"]',
  );
const tap = () =>
  act(async () => {
    back()?.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }),
    );
  });

it("keeps the workspace on a tab", async () => {
  await show(lead("/leads"));
  expect(host.textContent).toBe("Workspace");
  expect(back()).toBeNull();
});

it("shows Back and the name on every other page, from the server's first paint", () => {
  host.innerHTML = renderToStaticMarkup(lead("/leads/notes"));
  expect(name()).toBe("Notes");
  expect(back()?.getAttribute("href")).toBe("/leads");
  expect(host.textContent).not.toContain("Workspace");
  // A page whose name the shell knows better (an upload's step).
  host.innerHTML = renderToStaticMarkup(lead("/analysis/new"));
  expect(name()).toBe("From the shell");
});

it("takes the page's own closer name and lets it go with the page", async () => {
  await show(
    lead(
      "/leads/shelf",
      <PageHeader title="Bin" back={{ href: "/leads", label: "Leads" }} />,
    ),
  );
  expect(name()).toBe("Bin");
  // While a tapped place's outline stands in, the page before it is silent.
  await show(
    lead("/leads/notes", <PageHeader title="Bin" />, { settled: false }),
  );
  expect(name()).toBe("Notes");
  await show(lead("/leads/shelf"));
  expect(name()).toBe("Archived");
});

it("goes up from a page opened by itself, once and in its place", async () => {
  await show(lead("/organisation/insights"));
  await tap();
  expect(router.replace.mock.calls).toEqual([["/reports"]]);
  expect(router.push).not.toHaveBeenCalled();
});

function View({ onBack }: { onBack: () => void }) {
  usePhoneHead({ title: "Tasks", onBack });
  return null;
}

it("gives a view inside a tab the bar, with the view's own Back", async () => {
  const onBack = vi.fn();
  await show(lead("/leads", <View onBack={onBack} />));
  expect(name()).toBe("Tasks");
  await tap();
  expect(onBack).toHaveBeenCalledOnce();
  expect(router.replace).not.toHaveBeenCalled();
  await show(lead("/leads"));
  expect(host.textContent).toBe("Workspace");
});
