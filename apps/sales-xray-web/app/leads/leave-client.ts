import { commandId, deskJson, deskRequest } from "./leads-client";

export type Availability = {
  person_id: string;
  name: string;
  revision: number;
  status: "available" | "on_leave";
  state: "available" | "scheduled" | "on_leave" | "ended";
  starts_on: string | null;
  ends_on: string | null;
  reason: string | null;
  assigned_leads: number;
  today: string;
  can_edit?: boolean;
};

export const readMyAvailability = async (signal?: AbortSignal) =>
  deskRequest<Availability>("/availability/me", { signal });

export const readAvailability = async (signal?: AbortSignal) =>
  deskRequest<{ people: Availability[] }>("/availability", { signal });

export type LeaveChoice =
  | { status: "available" }
  | {
      status: "on_leave";
      starts_on: string;
      ends_on: string | null;
      reason: string | null;
    };

export const saveAvailability = (
  value: Availability,
  choice: LeaveChoice,
  id = commandId(),
) =>
  deskRequest<Availability>(
    `/availability/${encodeURIComponent(value.person_id)}`,
    deskJson("PUT", {
      command_id: id,
      expected_revision: value.revision,
      ...choice,
    }),
  );

export function availabilityWords(value: Availability): string {
  const end = value.ends_on ? `through ${value.ends_on}` : "indefinitely";
  if (value.state === "scheduled")
    return `Leave from ${value.starts_on} ${end}`;
  if (value.state === "on_leave") return `On leave ${end}`;
  if (value.state === "ended") return "Available · leave ended";
  return "Available";
}
