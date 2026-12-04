import { expect, it } from "vitest";

import { normalizeCallData, toApi } from "./call-data-model";

it("preserves an explicit buyer tenant opt-in when saving ordinary pipeline settings", () => {
  const tenant = "90ec1979-0000-4000-8000-000000000001";
  const settings = normalizeCallData({
    config: {
      buyer_requirements: { tenant_ids: [tenant] },
      fast: { enabled: false },
      deep: { enabled: false },
    },
  });
  const api = toApi(settings.config);
  expect(api.buyer_requirements).toEqual({ tenant_ids: [tenant] });
  expect(api.fast).toMatchObject({ enabled: false });
  expect(api.deep).toMatchObject({ enabled: false });
});

it("keeps old settings opted out", () => {
  expect(toApi(normalizeCallData({}).config).buyer_requirements).toEqual({
    tenant_ids: [],
  });
});
