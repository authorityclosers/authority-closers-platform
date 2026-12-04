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
export function buyerBudget(value: BuyerProfile): string {
  const low = value.budget_min,
    high = value.budget_max;
  if (low === null && high === null) return "Not known";
  if (low === null) return `Up to ${buyerMoney(high!)}`;
  if (high === null) return `From ${buyerMoney(low)}`;
  return low === high
    ? buyerMoney(low)
    : `${buyerMoney(low)} – ${buyerMoney(high)}`;
}
