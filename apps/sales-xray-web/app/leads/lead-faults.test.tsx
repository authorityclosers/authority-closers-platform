// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { StageStepper } from "./stage-stepper";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const css = readFileSync(
  join(process.cwd(), "app/leads/lead-page.module.css"),
  "utf8",
);

// 23 Dec 2026: the line into the current stage was painted over the mark of
// the stage before it.
it("draws the path's lines between the marks, never through one", async () => {
  // Three columns of 100 px, each mark 26 px wide in its middle.
  const at = (node: HTMLElement) =>
    [...(node.parentElement?.children ?? [])].indexOf(node);
  const kept = new Map<string, PropertyDescriptor | undefined>();
  const mock = (name: string, read: (node: HTMLElement) => unknown) => {
    kept.set(
      name,
      Object.getOwnPropertyDescriptor(HTMLElement.prototype, name),
    );
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      get(this: HTMLElement) {
        return read(this);
      },
    });
  };
  mock("offsetParent", () => document.body);
  mock("offsetLeft", (node) =>
    node.tagName === "LI" ? at(node) * 100 : "stepDot" in node.dataset ? 37 : 0,
  );
  mock("offsetWidth", (node) => (node.tagName === "LI" ? 100 : 26));
  // As a browser does: told once the page is laid out.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly run: () => void) {}
      observe() {
        this.run();
      }
      disconnect() {}
    },
  );
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <StageStepper
        steps={[
          { key: "new", label: "New lead", kind: "new" },
          { key: "open", label: "Open", kind: "follow_up" },
          { key: "keen", label: "Interested", kind: "interested" },
        ]}
        current="keen"
        movable={new Set()}
        onPick={() => undefined}
      />,
    ),
  );
  const items = [...host.querySelectorAll("li")];
  const line = (index: number) => {
    const left =
      index * 100 +
      parseFloat(items[index].style.getPropertyValue("--line-from"));
    return [
      left,
      left + parseFloat(items[index].style.getPropertyValue("--line-span")),
    ];
  };
  // Marks stand at 37-63, 137-163 and 237-263.
  expect(line(1)).toEqual([68, 132]);
  expect(line(2)).toEqual([168, 229]);
  for (const [name, was] of kept) {
    if (was) Object.defineProperty(HTMLElement.prototype, name, was);
    else Reflect.deleteProperty(HTMLElement.prototype, name);
  }
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  host.remove();
});

it("names the current stage in the stage's own colour", () => {
  const rule =
    /\.step\[data-state="current"\] \.stepButton \{([^}]*)\}/.exec(css)?.[1] ??
    "";
  expect(rule).toContain("--stage-tone");
});

it("gives the foot the same air above its buttons and below them", () => {
  const dock = /\n\.dock \{([^}]*)\}/.exec(css)?.[1] ?? "";
  const top = /padding: (\d+px) 16px;/.exec(dock)?.[1];
  expect(top).toBe("12px");
  // On a phone the tab bar's curve comes on top of that, no other air.
  expect(
    css.includes(`padding-bottom: calc(${top} + var(--lx-slab-rise, 0px));`),
  ).toBe(true);
});

it("shows WhatsApp's own logo on the lead and on a roomy row", () => {
  const read = (name: string) =>
    readFileSync(join(process.cwd(), "app/leads", name), "utf8");
  const sheet = read("lead-sheet.tsx");
  expect(sheet.includes("icon={<WhatsAppLogo")).toBe(true);
  expect(sheet.includes("function WhatsAppGlyph")).toBe(false);
  const row = read("desk-view.tsx");
  const acts = row.split('data-sx-feature="leads_row_whatsapp"').slice(1);
  expect(acts).toHaveLength(2);
  for (const act of acts) expect(act.slice(0, 600)).toContain("<WhatsAppLogo");
});
