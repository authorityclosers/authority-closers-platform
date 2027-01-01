/** Why nobody talked, in the words every screen uses. */
export const MISSED: { key: string; label: string }[] = [
  { key: "did_not_pick", label: "No answer" },
  { key: "busy", label: "Busy" },
  { key: "disconnected", label: "Cut the call" },
  { key: "switched_off", label: "Phone switched off" },
  { key: "out_of_coverage", label: "No network" },
  // Not "Call didn't go through": it read as the heading again (persona QA).
  { key: "not_connected", label: "Couldn't connect" },
  { key: "invalid_number", label: "Wrong number" },
  { key: "not_in_use", label: "Number not in use" },
  { key: "incoming_not_available", label: "Can't take calls" },
  { key: "other", label: "Something else" },
];

/** The saved reason's word; none said is "No answer". */
export const missedWord = (reason: string | null): string =>
  MISSED.find((item) => item.key === reason)?.label ?? "No answer";
