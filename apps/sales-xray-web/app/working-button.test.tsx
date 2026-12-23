// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { requestBegan, watchWorking, WORKING } from "./working-button";

let stop: () => void;
let host: HTMLDivElement;

beforeEach(() => {
  window.history.replaceState(null, "", "/leads");
  host = document.createElement("div");
  host.innerHTML = `
    <button type="button" class="save">Save</button>
    <button type="button" class="other">Cancel</button>
    <button type="button" class="tick" aria-label="Done"><i></i></button>
    <button type="button" class="more" aria-label="More">+</button>
    <button type="button" role="switch" class="switch">Taking leads</button>
    <button type="button" class="enter" data-sx-feature="signin_email_send_code">Send code</button>`;
  document.body.append(host);
  stop = watchWorking(document);
});

afterEach(() => {
  stop();
  host.remove();
  vi.useRealTimers();
});

const at = (name: string) => host.querySelector<HTMLButtonElement>(`.${name}`)!;
const works = (name: string) => at(name).getAttribute(WORKING);
/** The page's own answer to a tap, as React would write it. */
const busy = async (name: string, words?: string) => {
  at(name).disabled = true;
  if (words) at(name).firstChild!.textContent = words;
  await Promise.resolve();
};
const free = async (name: string, words?: string) => {
  at(name).disabled = false;
  if (words) at(name).firstChild!.textContent = words;
  await Promise.resolve();
};

it("shows the tapped button at work until it is done, and only that one", async () => {
  at("save").click();
  expect(works("save")).toBeNull();
  await busy("save", "Saving…");
  await busy("other");
  expect(works("save")).toBe("light");
  expect(works("other")).toBeNull();
  await free("save", "Save");
  expect(works("save")).toBeNull();
});

it("shows it for a button without words while its request runs", async () => {
  at("tick").click();
  const answered = requestBegan();
  await busy("tick");
  expect(works("tick")).toBe("light");
  answered();
  await free("tick");
  expect(works("tick")).toBeNull();
});

it("says nothing for a button that only reached its end", async () => {
  vi.useFakeTimers();
  // A request of something else, on its way before the tap.
  const other = requestBegan();
  at("more").click();
  await busy("more");
  expect(works("more")).toBeNull();
  other();
});

it("lets go when the request ended and the button stays shut", async () => {
  vi.useFakeTimers();
  at("tick").click();
  const answered = requestBegan();
  await busy("tick");
  expect(works("tick")).toBe("light");
  answered();
  vi.advanceTimersByTime(1000);
  expect(works("tick")).toBeNull();
});

it("leaves switches, signing in and the call report alone", async () => {
  for (const name of ["switch", "enter"]) {
    at(name).click();
    await busy(name, "Saving…");
    expect(works(name)).toBeNull();
  }
  window.history.replaceState(
    null,
    "",
    "/analysis/calls/11111111-2222-4333-8444-555555555555",
  );
  at("save").click();
  await busy("save", "Saving…");
  expect(works("save")).toBeNull();
});

it("leaves signing in and out, agreeing and plans alone wherever they stand", async () => {
  for (const feature of [
    "settings_signin_emails_send_code",
    "shell_settings_menu_sign_out",
    "settings_index_sign_out",
    "account_delete_delete_my_account",
    "askdipak_ai_consent_agree",
    "connect_person_consent_allow",
    "capture_setup_flow_i_agree",
    "consent_renewal_main_accept",
    "settings_plan_overview_yes_stop_renewal",
    "plans_checkout_drawer_pay",
    "billing_main_cancel_renewal",
  ]) {
    at("save").setAttribute("data-sx-feature", feature);
    at("save").click();
    await busy("save", "Saving…");
    expect([feature, works("save")]).toEqual([feature, null]);
    await free("save", "Save");
  }
  at("save").setAttribute("data-sx-feature", "leads_assigning_in_save");
  at("save").click();
  await busy("save", "Saving…");
  expect(works("save")).toBe("light");
});

it("only fades a button that draws its own layer", async () => {
  at("save").innerHTML = 'Save<span style="position: absolute"></span>';
  at("save").click();
  await busy("save");
  at("save").setAttribute("aria-busy", "true");
  await Promise.resolve();
  expect(works("save")).toBe("breathe");
});

it("shows a link that leaves through the server at work until the other page is there", () => {
  vi.useFakeTimers();
  const link = document.createElement("a");
  link.href = "/v1/lead-desk/meta/connect-sources";
  link.textContent = "Connect Facebook";
  link.addEventListener("click", (event) => event.preventDefault());
  const inside = document.createElement("a");
  inside.href = "/leads";
  inside.addEventListener("click", (event) => event.preventDefault());
  host.append(link, inside);
  // A finger that lifts after a scroll is not a tap yet.
  link.dispatchEvent(new Event("pointerup", { bubbles: true }));
  expect(link.getAttribute(WORKING)).toBeNull();
  link.click();
  inside.click();
  expect(link.getAttribute(WORKING)).toBe("light");
  expect(inside.getAttribute(WORKING)).toBeNull();
  document.dispatchEvent(new Event("visibilitychange"));
  expect(link.getAttribute(WORKING)).toBeNull();
  link.click();
  vi.advanceTimersByTime(8_000);
  expect(link.getAttribute(WORKING)).toBeNull();
});
