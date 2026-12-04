import { deskJson, deskRequest } from "./leads-client";

export type BuyerProfile = {
  bhk_preferences: string[];
  budget_min: number | null;
  budget_max: number | null;
  purchase_timeline: string | null;
  finance_readiness: string | null;
  buyer_persona: string | null;
  buying_purpose: string | null;
  preferred_location: string | null;
  current_location: string | null;
  occupation: string | null;
};
export type BuyerView = {
  lead_id: string;
  revision: number;
  profile: BuyerProfile;
  event_id: string | null;
  field_sources: Record<string, string>;
  can_edit: boolean;
  can_undo: boolean;
};

const path = (id: string) => `/leads/${encodeURIComponent(id)}/buyer-profile`;
export const readBuyerProfile = (id: string, signal?: AbortSignal) =>
  deskRequest<BuyerView>(path(id), { signal });
export const saveBuyerProfile = (
  value: BuyerView,
  patch: Partial<BuyerProfile>,
  id: string,
) =>
  deskRequest<BuyerView>(
    path(value.lead_id),
    deskJson("PATCH", {
      command_id: id,
      expected_revision: value.revision,
      patch,
    }),
  );
export const undoBuyerProfile = (value: BuyerView, id: string) =>
  deskRequest<BuyerView>(
    `${path(value.lead_id)}/undo`,
    deskJson("POST", {
      command_id: id,
      expected_revision: value.revision,
      event_id: value.event_id,
    }),
  );

export const BHK = [
  ["1_bhk", "1 BHK"],
  ["2_bhk", "2 BHK"],
  ["3_bhk", "3 BHK"],
  ["4_bhk", "4+ BHK"],
  ["plot_land", "Plot / land"],
  ["penthouse_villa", "Penthouse / villa"],
] as const;
export const BUYER_CHOICES = {
  purchase_timeline: [
    ["immediate", "Immediate (0–15 days)"],
    ["within_30_days", "Within 30 days"],
    ["30_60_days", "30–60 days"],
    ["60_90_days", "60–90 days"],
    ["more_than_90_days", "90+ days / exploring"],
  ],
  finance_readiness: [
    ["pre_approved_loan", "Pre-approved loan"],
    ["self_funded", "Self-funded / cash ready"],
    ["loan_required", "Home loan required"],
  ],
  buyer_persona: [
    ["end_user", "End user / first-time buyer"],
    ["investor", "Real estate investor"],
  ],
  buying_purpose: [
    ["self_use", "Self-use"],
    ["investment", "Capital appreciation"],
    ["rental_income", "Rental income"],
  ],
} as const;
export const BUYER_LABELS: Record<keyof BuyerProfile, string> = {
  bhk_preferences: "BHK preference",
  budget_min: "Minimum budget (₹)",
  budget_max: "Maximum budget (₹)",
  purchase_timeline: "Purchase timeline",
  finance_readiness: "Finance readiness",
  buyer_persona: "Buyer persona",
  buying_purpose: "Buying purpose",
  preferred_location: "Preferred location",
  current_location: "Current location / city",
  occupation: "Occupation / company",
};
export function buyerMoney(value: number): string {
  if (value >= 10000000)
    return `₹${(value / 10000000).toLocaleString("en-IN", { maximumFractionDigits: 7 })} crore`;
  if (value >= 100000)
    return `₹${(value / 100000).toLocaleString("en-IN", { maximumFractionDigits: 5 })} lakh`;
  return `₹${value.toLocaleString("en-IN")}`;
}
export function buyerBudget(
  value: Pick<BuyerProfile, "budget_min" | "budget_max">,
): string {
  const low = value.budget_min,
    high = value.budget_max;
  if (low === null && high === null) return "Not known";
  if (low === null) return `Up to ${buyerMoney(high!)}`;
  if (high === null) return `From ${buyerMoney(low)}`;
  return low === high
    ? buyerMoney(low)
    : `${buyerMoney(low)} – ${buyerMoney(high)}`;
}

export const EMPTY_BUYER_PROFILE: BuyerProfile = {
  bhk_preferences: [],
  budget_min: null,
  budget_max: null,
  purchase_timeline: null,
  finance_readiness: null,
  buyer_persona: null,
  buying_purpose: null,
  preferred_location: null,
  current_location: null,
  occupation: null,
};
export type BuyerSummary = Pick<
  BuyerProfile,
  | "bhk_preferences"
  | "budget_min"
  | "budget_max"
  | "purchase_timeline"
  | "preferred_location"
>;
export function buyerSummary(value: BuyerSummary): string {
  return [
    BHK.filter(([key]) => value.bhk_preferences.includes(key))
      .map(([, label]) => label)
      .join(", "),
    value.budget_min !== null || value.budget_max !== null
      ? buyerBudget(value)
      : "",
    BUYER_CHOICES.purchase_timeline.find(
      ([key]) => key === value.purchase_timeline,
    )?.[1],
    value.preferred_location,
  ]
    .filter(Boolean)
    .join(" · ");
}

export type BuyerRequirement = {
  object_id: string;
  recording_id: string;
  token: string;
  at: string;
  label: string;
  values: Partial<BuyerProfile>;
  evidence: {
    segment_id: string;
    quote: string;
    start_ms: number;
    end_ms: number;
    speaker: string;
  }[];
  transcript_revision: string;
};
export type BuyerRequirements = {
  lead_id: string;
  revision: number;
  can_review: boolean;
  items: BuyerRequirement[];
  limited: boolean;
};
export const readBuyerRequirements = (leadId: string, signal?: AbortSignal) =>
  deskRequest<BuyerRequirements>(`${path(leadId)}/requirements`, { signal });
export const reviewBuyerRequirements = (
  value: BuyerView,
  candidates: Record<string, string>,
  id: string,
) =>
  deskRequest<BuyerView>(
    `${path(value.lead_id)}/requirements/review`,
    deskJson("POST", {
      command_id: id,
      expected_revision: value.revision,
      candidates,
    }),
  );

export function buyerFieldValue(
  key: keyof BuyerProfile,
  profile: BuyerProfile,
): string {
  if (key === "bhk_preferences")
    return (
      BHK.filter(([choice]) => profile.bhk_preferences.includes(choice))
        .map(([, label]) => label)
        .join(", ") || "Not known"
    );
  if (key === "budget_min" || key === "budget_max")
    return profile[key] === null ? "Not known" : buyerMoney(profile[key]);
  if (key in BUYER_CHOICES)
    return (
      BUYER_CHOICES[key as keyof typeof BUYER_CHOICES].find(
        ([choice]) => choice === profile[key],
      )?.[1] || "Not known"
    );
  return String(profile[key] || "Not known");
}
