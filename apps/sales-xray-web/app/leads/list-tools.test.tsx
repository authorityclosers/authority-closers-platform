import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { RichNote, NumberChoice } from "./list-tools";
import { History } from "./lead-sheet";
import { fixtureDetail } from "../review-fixture/lead-pipeline/lead-pipeline-data";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let cleanup = () => {};
afterEach(async () => {
  await act(async () => cleanup());
});

it("renders supported note formatting while keeping HTML as text", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  cleanup = () => {
    root.unmount();
    host.remove();
  };
  await act(async () =>
    root.render(
      <RichNote text={"**Plan** and *call*\n- <img src=x onerror=alert(1)>"} />,
    ),
  );
  expect(host.querySelector("strong")?.textContent).toBe("Plan");
  expect(host.querySelector("em")?.textContent).toBe("call");
  expect(host.querySelector("img")).toBeNull();
  expect(host.textContent).toContain("<img");
});

it("offers each number and sends only the number the person picked", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  cleanup = () => {
    root.unmount();
    host.remove();
  };
  const pick = vi.fn();
  await act(async () =>
    root.render(
      <NumberChoice
        open
        numbers={["+919876543210", "+919123456780"]}
        onPick={pick}
        onClose={() => undefined}
      />,
    ),
  );
  const call = [...document.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("91234"),
  );
  expect(call).toBeDefined();
  await act(async () => call!.click());
  expect(pick).toHaveBeenCalledWith("+919123456780");
});

it("mounts timeline count chips and narrows events to notes", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  cleanup = () => {
    root.unmount();
    host.remove();
  };
  const events = fixtureDetail().events;
  await act(async () => root.render(<History events={events} />));
  const note = [...host.querySelectorAll("button")].find((button) =>
    /^Notes \(/.test(button.textContent ?? ""),
  );
  expect(note).toBeDefined();
  await act(async () => note!.click());
  expect(note!.getAttribute("aria-pressed")).toBe("true");
  expect(host.textContent).toContain("No events of this kind yet.");
  expect(host.querySelectorAll('li[data-kind="call"]')).toHaveLength(0);
});
