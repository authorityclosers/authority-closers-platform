// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { CallChoices, LanguageChoice } from "./call-choices";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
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

const analyse = () =>
  host.querySelector<HTMLButtonElement>(
    '[data-sx-feature="analysis_studio_upload"]',
  )!;
const box = () =>
  host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;

async function choices(
  props: Partial<ComponentProps<typeof CallChoices>> = {},
) {
  const onAgree = vi.fn();
  const onClick = vi.fn();
  await act(async () =>
    root.render(
      <CallChoices
        language={null}
        privacy={<p>The server&apos;s own words.</p>}
        privacyOpen={false}
        onPrivacyOpen={() => {}}
        agreed={false}
        agreeDisabled={false}
        onAgree={onAgree}
        analyse={{ disabled: true, busy: "", onClick }}
        blocked={null}
        {...props}
      />,
    ),
  );
  return { onAgree, onClick };
}

async function languages(
  props: Partial<ComponentProps<typeof LanguageChoice>> = {},
) {
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      <LanguageChoice
        offered={["en", "hi-Deva+en", "mr-Deva+en"]}
        value="en"
        disabled={false}
        onChange={onChange}
        {...props}
      />,
    ),
  );
  return onChange;
}

it("offers what the server offers in one row: English always, one more language with a tap", async () => {
  const onChange = await languages();
  const row = host.querySelector("#report-language")!;
  expect(row.textContent).toBe("Englishहिन्दीमराठी");
  // English is not a button: it can't be turned off.
  const buttons = row.querySelectorAll("button");
  expect(buttons).toHaveLength(2);
  expect([...buttons].map((b) => b.getAttribute("aria-pressed"))).toEqual([
    "false",
    "false",
  ]);
  await act(async () => buttons[1]!.click());
  expect(onChange).toHaveBeenCalledWith("mr-Deva+en");
});

it("goes back to English alone with a second tap", async () => {
  const onChange = await languages({ value: "hi-Deva+en" });
  const hindi = host.querySelector<HTMLButtonElement>(
    'button[data-key="hi-Deva+en"]',
  )!;
  expect(hindi.getAttribute("aria-pressed")).toBe("true");
  await act(async () => hindi.click());
  expect(onChange).toHaveBeenCalledWith("en");
});

it("asks nothing where English is the only language, and keeps one seen earlier", async () => {
  await languages({ offered: ["en"] });
  expect(host.innerHTML).toBe("");
  await languages({ offered: ["en"], value: "hi-Deva+en", disabled: true });
  expect(
    host.querySelector('button[data-key="hi-Deva+en"][aria-pressed="true"]'),
  ).not.toBeNull();
});

it("reads as the terms, the server's words one tap away, and one button", async () => {
  await choices();
  expect(host.querySelector("label")?.textContent).toBe(
    "I agree to the Terms and Privacy Policy.",
  );
  const details = host.querySelector("details")!;
  expect(details.open).toBe(false);
  expect(details.querySelector("summary")?.textContent).toBe("Privacy details");
  expect(details.textContent).toContain("The server's own words.");
  expect(analyse().textContent).toBe("Analyse my call");
  expect(host.querySelectorAll("button")).toHaveLength(1);
});

it("never analyses before the terms are ticked: a tap on Analyse points at the check box", async () => {
  const { onAgree, onClick } = await choices();
  expect(analyse().disabled).toBe(true);
  // The waiting button lets the tap through to what it stands on.
  await act(async () => analyse().parentElement!.click());
  expect(document.activeElement).toBe(box());
  expect(box().checked).toBe(false);
  expect(onAgree).not.toHaveBeenCalled();
  expect(onClick).not.toHaveBeenCalled();
});

it("points at nothing when Analyse is off for another reason, and says that reason", async () => {
  await choices({ blocked: "Analysis minutes used up." });
  await act(async () => analyse().parentElement!.click());
  expect(document.activeElement).not.toBe(box());
  expect(host.querySelector('[role="status"]')?.textContent).toBe(
    "Analysis minutes used up.",
  );
});

it("keeps the privacy details as they were seen when nothing may be changed", async () => {
  await choices({
    privacyOpen: true,
    onPrivacyOpen: undefined,
    agreeDisabled: true,
  });
  const click = new MouseEvent("click", { bubbles: true, cancelable: true });
  await act(async () => host.querySelector("summary")!.dispatchEvent(click));
  expect(click.defaultPrevented).toBe(true);
});
