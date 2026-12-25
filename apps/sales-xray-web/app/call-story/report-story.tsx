"use client";

/**
 * A finished report as its story: the report's own models, read the way the
 * report page reads them, turned into steps (story-steps.ts), with what can be
 * done for the lead behind the call.
 */
import { useMemo, useState } from "react";

import { callPath } from "../analysis-routes";
import { whatsappHref, type LeadDetail } from "../leads/leads-client";
import { useLeadLink } from "../leads/use-lead-link";
import { priceWords } from "../leads/price-talk";
import { reminderWords, tomorrowMorning } from "../leads/reminder-times";
import { PersonAvatar } from "../people/person-avatar";
import { factsFromCallReview } from "../prospect-facts";
import type { SalesReport, Transcript } from "../report-contract";
import type { DocumentReportData } from "../report-document-data";
import { useStory } from "../report-sections/shared";
import { useApplyUpdates } from "../xray-report/apply-updates";
import { useXrayView } from "../xray-report/panels";
import { CallStory, type StoryPerson } from "./call-story";
import { storySteps, type MoneyLine } from "./story-steps";
import { StoryNote } from "./story-wait";
import { landOf } from "./voice-land";

/** WhatsApp and Call, for whoever may work this lead. A call goes through the
 *  lead's own page: it knows the company's number and asks how it went. Its
 *  Back comes back to this step. */
export function useWaysOn(lead: LeadDetail | null) {
  const leadLink = useLeadLink();
  if (!lead?.can_edit || !lead.phone) return {};
  return {
    whatsapp: whatsappHref(lead.phone),
    call: leadLink(lead.lead.lead_id, true),
  };
}

/** What the sale is worth, only from what a person wrote down. */
function moneyOf(
  lead: LeadDetail | null,
  recorded: string | null,
  kind: string | null,
): MoneyLine | null {
  const lost = kind === "lost" || lead?.lead.stage === "lost";
  if (recorded) return { amount: recorded, words: lost ? "lost" : "won" };
  if (lead?.lead.stage === "won" && lead.won_amount)
    return { amount: priceWords(lead.won_amount), words: "won" };
  const price = lead?.price;
  if (!price?.amount) return null;
  const rest = lost ? "not won" : "still open";
  return {
    amount: priceWords(price.amount),
    words:
      price.said === "quoted" ? `quoted, ${rest}` : `is their budget, ${rest}`,
  };
}

export function ReportStory({
  callId,
  report,
  transcript,
  lead,
  setLead,
  audioSrc,
  facts = true,
  guesses = true,
  advice = true,
  onLeave,
  still,
}: {
  callId: string;
  report: SalesReport;
  transcript: Transcript;
  lead: LeadDetail | null;
  setLead: (next: LeadDetail) => void;
  audioSrc: string | null;
  /** What the workspace's report settings leave out is not told here either:
   *  the customer's facts, the analysis's guesses, what to do differently. */
  facts?: boolean;
  guesses?: boolean;
  advice?: boolean;
  onLeave: () => void;
  still?: boolean;
}) {
  const data = useMemo<DocumentReportData>(
    () => ({ report, transcript }),
    [report, transcript],
  );
  const { model, people } = useStory(data, callId);
  const view = useXrayView(data, callId, null);
  const seller = people.roles?.seller ?? null;
  const prospect = people.roles?.prospect ?? null;
  const roles = useMemo(
    () => (seller && prospect ? { seller, prospect } : null),
    [seller, prospect],
  );
  const land = useMemo(() => landOf(transcript, roles), [transcript, roles]);
  const { outcome } = view;
  const steps = useMemo(
    () =>
      storySteps({
        report,
        transcript,
        model: model === "unavailable" ? null : model,
        view,
        roles,
        facts: facts ? factsFromCallReview(report.structure, transcript) : null,
        guesses,
        advice,
        money: moneyOf(
          lead,
          outcome.origin === "person" ? (outcome.value?.amount ?? null) : null,
          outcome.kind,
        ),
        lead: !!lead?.can_edit,
      }),
    [
      report,
      transcript,
      model,
      view,
      roles,
      lead,
      outcome,
      facts,
      guesses,
      advice,
    ],
  );

  const ways = useWaysOn(lead);
  const next = steps.find((step) => step.key === "next");
  const date = next?.key === "next" ? next.date : null;
  const { apply, applicable, sheets } = useApplyUpdates({
    lead,
    amount: null,
    date,
    onChanged: setLead,
  });
  const at = lead?.lead.next_action_at
    ? new Date(lead.lead.next_action_at)
    : null;
  const [now] = useState(() => new Date());
  const set = at && at > now ? reminderWords(at, now) : null;
  const closed = ["won", "lost", "junk"].includes(lead?.lead.stage ?? "");
  const followUp =
    apply && !closed
      ? () => {
          const asked = { key: "next_call", label: "Next call" } as const;
          const said = date ? { ...asked, date } : null;
          // A day that has gone, or none said: tomorrow morning to begin with.
          const good =
            said &&
            applicable(said) &&
            new Date(date!.length > 10 ? date! : `${date}T23:59`) > now;
          void apply(
            good
              ? said
              : {
                  ...asked,
                  date: tomorrowMorning(
                    now,
                    lead?.work_hours ?? null,
                  ).toISOString(),
                },
          ).catch(() => undefined);
        }
      : null;

  if (!steps.length || !land)
    return (
      <StoryNote
        title="Nothing to tell from this call"
        words="Too little was said for a story. What there is stands in the report."
        reportHref={callPath(callId)}
        onLeave={onLeave}
        still={still}
      />
    );
  const heardName = (id: string | null) => {
    const person = people.person(id);
    return person && !/^Speaker \d+$/.test(person.name) ? person : null;
  };
  const face = (person: ReturnType<typeof heardName>): StoryPerson | null =>
    person ? { name: person.name, face: person.avatar } : null;
  const customer: StoryPerson | null = lead
    ? {
        name: lead.lead.name,
        face: (size) => (
          <PersonAvatar personId={null} name={lead.lead.name} size={size} />
        ),
      }
    : face(heardName(prospect));
  return (
    <CallStory
      steps={steps}
      land={land}
      name={customer?.name ?? null}
      people={{ customer, seller: face(heardName(seller)) }}
      audioSrc={audioSrc}
      reportHref={callPath(callId)}
      actions={{ ...ways, followUp, set }}
      onLeave={onLeave}
      sheets={sheets}
      still={still}
    />
  );
}
