// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { Address, addressParts, NameOrAddress } from "./address";

it("breaks an email after the @ and nowhere else", () => {
  expect(
    addressParts("priya.kulkarni.sales@brightlinecoaching.example"),
  ).toEqual(["priya.kulkarni.sales@", "brightlinecoaching.example"]);
  expect(addressParts("brightline.example.in")).toEqual([
    "brightline.example.in",
  ]);
});

it("breaks a web address between its parts", () => {
  expect(addressParts("https://app.example.com/v1/mcp?key=a&b=c")).toEqual([
    "https://",
    "app.example.com/",
    "v1/",
    "mcp?",
    "key=a&",
    "b=c",
  ]);
});

it("keeps every letter, with no dots in the middle", () => {
  for (const value of [
    "priya.kulkarni-sales@mail.brightline.example",
    "https://app.example.com/hooks/sales-xray/",
    "@",
    "a@",
  ]) {
    const page = document.createElement("div");
    page.innerHTML = renderToStaticMarkup(<Address value={value} />);
    expect(page.textContent).toBe(value);
  }
});

it("leaves a person's name as it is", () => {
  expect(renderToStaticMarkup(<NameOrAddress value="Asha Menon" />)).toBe(
    "Asha Menon",
  );
});

it("slides on one line on a phone: no break inside a part", () => {
  const css = readFileSync(
    join(process.cwd(), "app", "ui", "address.module.css"),
    "utf8",
  );
  expect(css).toMatch(
    /prefers-reduced-motion: no-preference\) \{\s*\.part wbr \{\s*display: none;/,
  );
});
