import type { MeetingView } from "./pipeline-client";

export const VISIT_OUTCOMES = [
  ["interested", "Interested"],
  ["needs_time", "Needs time"],
  ["not_interested", "Not interested"],
  ["other", "Other"],
] as const;
export const CANCEL_REASONS = [
  ["buyer_unavailable", "Buyer unavailable"],
  ["seller_unavailable", "Seller unavailable"],
  ["plans_changed", "Plans changed"],
  ["other", "Other"],
] as const;

export function visitUrgency(starts: string, now: number) {
  const minutes = (Date.parse(starts) - now) / 60_000;
  if (minutes < 0)
    return { label: "Past due · record what happened", tone: "late" };
  if (minutes <= 30) return { label: "Starting soon", tone: "soon" };
  if (minutes <= 24 * 60) return { label: "Within 24 hours", tone: "today" };
  return { label: "Upcoming", tone: "later" };
}

export function buyerVisitText(
  meeting: MeetingView,
  name: string,
  cancelled = false,
) {
  const at = new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "long",
  }).format(new Date(meeting.starts_at));
  const map = meeting.location
    ? `https://www.google.com/maps/search/?${new URLSearchParams({ api: "1", query: meeting.location })}`
    : null;
  return [
    `Hi ${name},`,
    cancelled
      ? `Your visit on ${at} is cancelled. Please let me know a good time to reschedule.`
      : `Your ${meeting.mode === "in_person" ? "visit" : "meeting"} is on ${at}.`,
    meeting.location,
    !cancelled ? map : null,
    !cancelled ? meeting.link : null,
  ]
    .filter(Boolean)
    .join("\n");
}

export function buyerWhatsApp(
  phone: string | null,
  text: string,
): string | null {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return null;
  return `https://wa.me/${digits}?${new URLSearchParams({ text })}`;
}
