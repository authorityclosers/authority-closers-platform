import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { Fold, one, PlateRow } from "./one";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("marks a page's own element and keeps its class", () => {
  expect(one("page").className.split(" ")[0]).toBe("page");
  expect(one()).toHaveProperty("data-one", "");
});

it("is a link where a row opens a place, and says its value", async () => {
  await act(async () =>
    root.render(
      <PlateRow
        data-sx-feature="fictional_row"
        href="/leads"
        name="New leads"
        value={6}
      />,
    ),
  );
  const row = host.querySelector<HTMLElement>("[data-sx-feature]")!;
  expect(row.tagName).toBe("A");
  expect(row.getAttribute("href")).toBe("/leads");
  expect(row.textContent).toBe("New leads6");
});

it("keeps what a closed fold holds out of reach until its row opens it", async () => {
  const toggle = vi.fn();
  const draw = (open: boolean) =>
    act(async () =>
      root.render(
        <>
          <PlateRow
            data-sx-feature="fictional_row"
            name="Not started"
            open={open}
            controls="fold"
            onClick={toggle}
          />
          <Fold id="fold" open={open}>
            <button type="button">Inside</button>
          </Fold>
        </>,
      ),
    );
  await draw(false);
  const row = host.querySelector<HTMLButtonElement>("[data-sx-feature]")!;
  const inside = [...host.querySelectorAll("button")].at(-1)!;
  expect(row.getAttribute("aria-expanded")).toBe("false");
  expect(inside.closest("[inert]")).not.toBeNull();
  await act(async () => row.click());
  expect(toggle).toHaveBeenCalledOnce();
  await draw(true);
  expect(row.getAttribute("aria-expanded")).toBe("true");
  expect(inside.closest("[inert]")).toBeNull();
});
