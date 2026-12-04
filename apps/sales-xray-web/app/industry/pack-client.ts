"use client";

import { useCallback, useSyncExternalStore } from "react";
import { commandId, deskJson, deskRequest } from "../leads/leads-client";
import { onWorkspaceChange, workspaceGeneration } from "../workspace-change";

export type FieldType =
  | "text"
  | "number"
  | "money_inr"
  | "percent"
  | "select"
  | "multi_select"
  | "tags"
  | "date"
  | "datetime"
  | "yes_no"
  | "phone"
  | "link_project"
  | "select_dynamic";
export type FieldValue = string | boolean | readonly string[] | null;
export type FieldDefinition = {
  key: string;
  label: string;
  type: FieldType;
  group: string;
  options: readonly string[];
  subtypes: readonly string[];
  sensitive: boolean;
  visible_to: readonly string[];
  archived: boolean;
  evidence?: string;
};
export type DefinitionView = { definition: FieldDefinition; revision: number };
export type Choice = {
  pack_id: string | null;
  subtype: string | null;
  pack_version: number;
  features: Record<string, boolean>;
  prompt_dismissed: boolean;
};
export type WorkspacePack = {
  tenant_id: string;
  revision: number;
  choice: Choice;
  can_manage: boolean;
  offer_choice: boolean;
  suggestion: string | null;
  features: Record<string, boolean> | null;
  words: Record<string, string> | null;
};
export type Catalog = {
  workspace: WorkspacePack;
  fields: readonly DefinitionView[];
  token: string;
};
export type LeadFields = {
  revision: number;
  lead_revision: number;
  catalog_token: string;
  fields: readonly DefinitionView[];
  values: Record<string, FieldValue>;
  can_edit: boolean;
};
export type Pack = {
  id: string;
  version: number;
  name: string;
  icon: string;
  subtypes: readonly { id: string; name: string; note: string }[];
  words: Record<string, string>;
  stage_profiles: Record<string, string>;
  features: readonly string[];
};
export const featureNames: Record<string, string> = {
  buyer_profile: "Buyer profile",
  buyer_score: "Buyer score",
  projects: "Projects and inventory",
  site_visits: "Site visits",
  portals: "Property portals",
  project_performance: "Project performance",
  real_estate_call_ai: "Real-estate call facts",
  project_whatsapp_routing: "Project WhatsApp routing",
};

export async function readCatalog(signal?: AbortSignal): Promise<Catalog> {
  const value = await deskRequest<Catalog>("/field-catalog", { signal });
  if (
    !value ||
    !Array.isArray(value.fields) ||
    !value.workspace ||
    typeof value.token !== "string"
  )
    throw new Error("The workspace fields could not be read.");
  return value;
}
export async function readPacks(
  signal?: AbortSignal,
): Promise<{ version: number; packs: readonly Pack[] }> {
  const value = await deskRequest<{ version: number; packs: readonly Pack[] }>(
    "/industry-packs",
    { signal },
  );
  if (!value || !Array.isArray(value.packs))
    throw new Error("The business types could not be read.");
  return value;
}
export const saveChoice = (
  current: WorkspacePack,
  choice: Choice,
  id = commandId(),
) =>
  deskRequest<WorkspacePack>(
    "/industry-pack",
    deskJson("PUT", {
      ...choice,
      tenant_id: current.tenant_id,
      expected_revision: current.revision,
      command_id: id,
    }),
  );
export const saveDefinition = (
  current: DefinitionView,
  definition: FieldDefinition,
  tenantId: string,
  id = commandId(),
) =>
  deskRequest<Catalog>(
    "/field-definitions",
    deskJson("PUT", {
      definition,
      tenant_id: tenantId,
      expected_revision: current.revision,
      command_id: id,
    }),
  );
export const readLeadFields = (id: string, signal?: AbortSignal) =>
  deskRequest<LeadFields>(`/leads/${encodeURIComponent(id)}/fields`, {
    signal,
  });
export const saveLeadFields = (
  id: string,
  current: LeadFields,
  values: Record<string, FieldValue>,
  command = commandId(),
) =>
  deskRequest<LeadFields>(
    `/leads/${encodeURIComponent(id)}/fields`,
    deskJson("PUT", {
      command_id: command,
      expected_revision: current.revision,
      expected_lead_revision: current.lead_revision,
      catalog_token: current.catalog_token,
      values,
    }),
  );

/** One in-memory catalog read shared by the open surface; never persisted across workspaces. */
type CatalogState = {
  generation: number;
  value: Catalog | null;
  error: string | null;
};
const SERVER_STATE: CatalogState = { generation: -1, value: null, error: null };
let catalogState: CatalogState = {
  generation: workspaceGeneration(),
  value: null,
  error: null,
};
let catalogRequest: AbortController | null = null;
let loading = false;
const catalogListeners = new Set<() => void>();
const emitCatalog = () => {
  for (const listener of catalogListeners) listener();
};
function reloadCatalog() {
  catalogRequest?.abort();
  const request = new AbortController();
  catalogRequest = request;
  loading = true;
  const generation = workspaceGeneration();
  readCatalog(request.signal).then(
    (value) => {
      if (request.signal.aborted || generation !== workspaceGeneration())
        return;
      loading = false;
      catalogState = { generation, value, error: null };
      emitCatalog();
    },
    (reason) => {
      if (request.signal.aborted || generation !== workspaceGeneration())
        return;
      loading = false;
      catalogState = {
        generation,
        value: null,
        error:
          reason instanceof Error
            ? reason.message
            : "The workspace fields could not be read.",
      };
      emitCatalog();
    },
  );
}
onWorkspaceChange((reread) => {
  catalogRequest?.abort();
  loading = false;
  catalogState = {
    generation: workspaceGeneration(),
    value: null,
    error: null,
  };
  emitCatalog();
  if (reread && catalogListeners.size) reloadCatalog();
});
function subscribeCatalog(listener: () => void) {
  catalogListeners.add(listener);
  if (catalogListeners.size === 1) {
    window.addEventListener("focus", reloadCatalog);
    if (!loading && !catalogState.value && !catalogState.error) reloadCatalog();
  }
  return () => {
    catalogListeners.delete(listener);
    if (!catalogListeners.size) {
      catalogRequest?.abort();
      loading = false;
      catalogState = {
        generation: workspaceGeneration(),
        value: null,
        error: null,
      };
      window.removeEventListener("focus", reloadCatalog);
    }
  };
}
export function useCatalog(active = true) {
  const subscribe = useCallback(
    (listener: () => void) => (active ? subscribeCatalog(listener) : () => {}),
    [active],
  );
  const state = useSyncExternalStore(
    subscribe,
    () => catalogState,
    () => SERVER_STATE,
  );
  return {
    catalog:
      active && state.generation === workspaceGeneration() ? state.value : null,
    error:
      active && state.generation === workspaceGeneration() ? state.error : null,
    reload: reloadCatalog,
  };
}

/** Tags stay editable as text until submission; every channel sends the same typed list. */
export function valuesForApi(
  fields: readonly DefinitionView[],
  values: Record<string, FieldValue>,
): Record<string, FieldValue> {
  const definitions = new Map(
    fields.map((item) => [item.definition.key, item.definition]),
  );
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      key,
      definitions.get(key)?.type === "tags" && typeof value === "string"
        ? value
            .split(",")
            .map((v) => v.trim())
            .filter(Boolean)
        : value,
    ]),
  );
}

export type FieldRows = {
  fields: readonly DefinitionView[];
  token: string;
  values: Record<string, Record<string, FieldValue>>;
  names: Record<string, string>;
};
export function readFieldRows(ids: readonly string[], signal?: AbortSignal) {
  const query = new URLSearchParams(ids.map((id) => ["lead", id]));
  return deskRequest<FieldRows>(`/lead-fields?${query}`, { signal });
}

export function displayFieldValue(
  definition: FieldDefinition,
  value: FieldValue | undefined,
): string {
  if (value == null) return "";
  if (Array.isArray(value)) return value.join(", ");
  if (value === true) return "Yes";
  if (value === false) return "No";
  const text = String(value);
  if (definition.type === "money_inr" && /^\d+(?:\.\d+)?$/.test(text))
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: "INR",
      maximumFractionDigits: 2,
    }).format(Number(text));
  if (definition.type === "percent") return `${text}%`;
  return text;
}
