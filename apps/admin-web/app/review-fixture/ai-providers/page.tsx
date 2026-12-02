import { notFound } from "next/navigation";

import { AiControl } from "../../sales-xray/ai-control";
import type { AiControlData } from "../../sales-xray/ai-control-data";
import { Page, PageHeader } from "../../ui/kit";

const data: AiControlData = {
  environment: "staging",
  sealing: true,
  connections: [
    {
      id: "fictional-connection",
      provider: "Example provider",
      kind: "openai_compatible",
      base_url: "https://example.invalid/v1",
      hint: "1234",
      models: ["example-text-model", "example-long-context-model"],
      tested: true,
      legacy: false,
    },
  ],
  features: [
    {
      id: "call_data.fast",
      name: "Call analysis",
      selectable: true,
      revision: 0,
      targets: [],
      frozen: true,
      deterministic: false,
    },
    {
      id: "ask_dipak",
      name: "Ask Dipak",
      selectable: true,
      revision: 0,
      targets: [],
      frozen: false,
      deterministic: true,
    },
    {
      id: "lead_desk_ai",
      name: "Lead replies",
      revision: 0,
      targets: [],
      frozen: false,
      deterministic: false,
    },
  ],
  usage: [
    {
      day: "2026-12-02",
      connection_id: "fictional-connection",
      feature: "lead_desk_ai",
      attempts: 1,
      input_tokens: 12,
      output_tokens: 2,
      cost_usd: null,
      unknown_cost: 1,
    },
  ],
};

export default async function AiProvidersFixture({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; empty?: string }>;
}) {
  if (process.env.NODE_ENV !== "development") notFound();
  const params = await searchParams;
  const tab = ["hub", "models", "routing", "usage"].includes(params.tab ?? "")
    ? params.tab!
    : "hub";
  return (
    <Page>
      <PageHeader
        title="AI providers"
        context={["Review fixture: synthetic data"]}
      />
      <AiControl
        tab={tab}
        data={params.empty ? { ...data, connections: [], usage: [] } : data}
      />
    </Page>
  );
}
