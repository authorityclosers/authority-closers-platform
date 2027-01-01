import { afterEach, expect, it, vi } from "vitest";

import { setWriteIdentity } from "../../sync/write-queue";
import { moneySend } from "../money/money-client";
import { disconnectPay } from "./pay-client";
import { deskSend } from "./products-client";

afterEach(() => {
  setWriteIdentity(null);
  vi.unstubAllGlobals();
});

it("binds immediate money and product changes to the workspace on screen", async () => {
  const seen: (string | null)[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    seen.push(new Headers(init.headers).get("x-lead-desk-sender"));
    return Response.json({});
  });
  setWriteIdentity("seller:first");
  await disconnectPay();
  await moneySend("PUT", "/commission", { on: true });
  setWriteIdentity("seller:second");
  await deskSend("POST", "/v1/lead-desk/products", {});
  expect(seen).toEqual(["seller:first", "seller:first", "seller:second"]);
});
