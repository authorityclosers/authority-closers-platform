import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { CompanyName, companyLines } from "./company-name";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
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

it("writes a company's last word large, under the others", () => {
  expect(companyLines("Authority Closers")).toEqual(["Authority", "Closers"]);
  expect(companyLines("  Sample   Homes  ")).toEqual(["Sample", "Homes"]);
  expect(companyLines("Sandbox")).toEqual([null, "Sandbox"]);
  // Two short words over the last one stay as they are.
  expect(companyLines("Sample Learning Academy")).toEqual([
    "Sample Learning",
    "Academy",
  ]);
});

it("never writes only the company's form large", () => {
  expect(companyLines("Sample Homes LLP")).toEqual(["Sample", "Homes LLP"]);
  expect(companyLines("Sample LLP")).toEqual([null, "Sample LLP"]);
  expect(companyLines("Sample Technologies Pvt. Ltd.")).toEqual([
    "Sample Technologies",
    "Pvt. Ltd.",
  ]);
});

it("shares a long name out, so both lines can be read", () => {
  expect(companyLines("Sample Riverside Developers Pune")).toEqual([
    "Sample Riverside",
    "Developers Pune",
  ]);
  expect(companyLines("Sample Ganga Property Consultants LLP")).toEqual([
    "Sample Ganga Property",
    "Consultants LLP",
  ]);
  // One word that no line can hold stays whole.
  expect(companyLines("Samplevenkataramanaswamy Homes")).toEqual([
    "Samplevenkataramanaswamy",
    "Homes",
  ]);
});

it("slides both lines together when one is still too long", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(136);
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      // The upper line is the wider one; the box itself says nothing of it.
      return this.tagName === "SMALL" ? 171 : this.tagName === "B" ? 130 : 136;
    },
  );
  await act(async () =>
    root.render(<CompanyName name="Sample Ganga Property Consultants LLP" />),
  );
  const box = host.firstElementChild as HTMLElement;
  expect(box.textContent).toBe("Sample Ganga PropertyConsultants LLP");
  expect(box.dataset.sliding).toBe("");
  expect(box.style.getPropertyValue("--slide-by")).toBe("-39px");
});

it("leaves a name that fits alone", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(136);
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(120);
  await act(async () => root.render(<CompanyName name="Authority Closers" />));
  const box = host.firstElementChild as HTMLElement;
  expect(box.dataset.sliding).toBeUndefined();
});
