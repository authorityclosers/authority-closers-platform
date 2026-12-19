// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import { IN_APP_ATTRIBUTE } from "../in-app";
import * as client from "./payments-client";

const ID = "00000000-0000-4000-8000-000000000001";
const RULES: client.PaySettings = {
  revision: 1,
  won_needs: "apps",
  auto_won: true,
  min_amount: 1,
  accounts: [],
  can_change: true,
  can_connect: true,
};
const ASKS: Record<string, () => Promise<unknown>> = {
  readPaySettings: () => client.readPaySettings(),
  savePayRules: () => client.savePayRules(RULES),
  connectRazorpay: () => client.connectRazorpay("live"),
  disconnectRazorpay: () => client.disconnectRazorpay(ID),
  readPayments: () => client.readPayments("all"),
  readLeadPayments: () => client.readLeadPayments(ID),
  recordPayment: () =>
    client.recordPayment(ID, { command_id: ID, amount: "199", method: "upi" }),
  decidePayment: () => client.decidePayment(ID, "confirm"),
  linkPayment: () => client.linkPayment(ID, ID),
};
/** Exported here, and never asks the server. */
const WORDS = [
  "PaymentsError",
  "methodWords",
  "money",
  "stateWords",
  "typedAmount",
];

const ANDROID = "Mozilla/5.0 (Linux; Android 15) Chrome/141.0 SalesXrayApp/1.0";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) SalesXrayApp/1.0";
const PHONE_BROWSER = "Mozilla/5.0 (Linux; Android 15) Chrome/141.0";

function arrive(agent: string) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(agent);
  const fetch = vi.fn(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute(IN_APP_ATTRIBUTE);
});

// The App Store and Google Play answers for the apps name no payment data (20 Dec 2026).
describe("payments never leave the phone apps", () => {
  it("names every request this file can make", () => {
    const others = Object.keys(client).filter((name) => !(name in ASKS));
    expect(others.sort()).toEqual(WORDS);
  });

  describe.each([
    ["Android", ANDROID],
    ["iPhone", IPHONE],
  ])("in the %s app", (_, agent) => {
    it.each(Object.keys(ASKS))("%s sends nothing", async (name) => {
      const fetch = arrive(agent);
      await expect(ASKS[name]()).rejects.toBeInstanceOf(client.PaymentsError);
      expect(fetch).not.toHaveBeenCalled();
    });
  });

  it("sends nothing from a page the app marked, whatever its user agent", async () => {
    const fetch = arrive(PHONE_BROWSER);
    document.documentElement.setAttribute(IN_APP_ATTRIBUTE, "");
    await expect(ASKS.recordPayment()).rejects.toThrow("website");
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(Object.keys(ASKS))("%s works on the website", async (name) => {
    const fetch = arrive(PHONE_BROWSER);
    await ASKS[name]();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
