import { AudioLines, Users } from "lucide-react";

import { callHref } from "../acquisition-client";
import { callTitle, unnamedCallName } from "../call-label";
import { roleLabel } from "../organisation/roles";
import { personHref } from "../organisation/people/person-data";
import type { Command } from "../ui/command-bar";
import { normal } from "./nav-catalog";

export async function searchDesktopRecords({
  query,
  signal,
  identity,
  people,
  go,
}: {
  query: string;
  signal: AbortSignal;
  identity: string | null;
  people: boolean;
  go: (href: string) => void;
}): Promise<Command[]> {
  const needle = normal(query);
  if (!needle || !identity) return [];
  const matches = (...words: (string | null | undefined)[]) =>
    normal(words.filter(Boolean).join(" ")).includes(needle);
  const readCalls = async () => {
    const { cachedCallsPage, readCallsList } = await import("../calls-cache");
    const page =
      cachedCallsPage(identity) ?? (await readCallsList(identity, signal));
    return page.submissions
      .flatMap((call): Command[] => {
        const title = callTitle(call.label, unnamedCallName(call.createdAt));
        if (!matches(title, call.owner?.name, call.lead?.name)) return [];
        return [
          {
            id: `call:${call.id}`,
            group: "Calls",
            label: title,
            hint: call.owner?.name,
            icon: <AudioLines size={16} />,
            run: () => go(callHref(call.id)),
          },
        ];
      })
      .slice(0, 5);
  };
  const readPeople = async () => {
    if (!people) return [];
    const { readMembers } = await import("../organisation/organisation-api");
    return (await readMembers(signal))
      .flatMap((member): Command[] => {
        const role =
          member.role === "member" ? "Salesperson" : roleLabel(member.role);
        const aliases =
          member.role === "member"
            ? "seller rep member सेल्समन विक्रेता salesman"
            : undefined;
        if (
          member.status !== "active" ||
          !member.name ||
          !matches(member.name, role, aliases)
        )
          return [];
        const id = member.personId;
        return [
          {
            id: `person:${id}`,
            group: "People",
            label: member.name,
            hint: role,
            icon: <Users size={16} />,
            run: () => go(personHref(id)),
          },
        ];
      })
      .slice(0, 5);
  };
  const records = await Promise.allSettled([readCalls(), readPeople()]);
  return signal.aborted
    ? []
    : records.flatMap((result) =>
        result.status === "fulfilled" ? result.value : [],
      );
}
