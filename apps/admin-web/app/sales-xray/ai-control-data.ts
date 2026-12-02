export type AiConnection = {
  id: string;
  provider: string;
  kind: string | null;
  base_url: string | null;
  hint: string;
  models: string[];
  tested: boolean;
  legacy: boolean;
};
export type AiTarget = { connection_id: string; model: string };
export type AiFeature = {
  id: string;
  name: string;
  revision: number;
  targets: AiTarget[];
  frozen: boolean;
  deterministic: boolean;
  selectable?: boolean;
};
export type AiUsage = {
  day: string;
  provider?: string | null;
  connection_id: string;
  feature: string;
  attempts: number;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_usd: string | null;
  unknown_cost: number;
};
export type AiControlData = {
  available?: boolean;
  environment: string;
  sealing: boolean;
  connections: AiConnection[];
  features: AiFeature[];
  usage: AiUsage[];
};

export function normalizeAiControl(value: unknown): AiControlData {
  const row = value as Partial<AiControlData> | null;
  if (
    !row ||
    typeof row.environment !== "string" ||
    !Array.isArray(row.connections) ||
    !Array.isArray(row.features) ||
    !Array.isArray(row.usage)
  )
    return {
      available: false,
      environment: "",
      sealing: false,
      connections: [],
      features: [],
      usage: [],
    };
  return {
    environment: row.environment,
    sealing: row.sealing === true,
    connections: row.connections.map((c) => ({
      id: String(c.id),
      provider: String(c.provider),
      kind: c.kind,
      base_url: c.base_url,
      hint: String(c.hint),
      models: Array.isArray(c.models)
        ? c.models.filter((m) => typeof m === "string")
        : [],
      tested: c.tested === true,
      legacy: c.legacy === true,
    })),
    features: row.features,
    usage: row.usage,
  };
}
