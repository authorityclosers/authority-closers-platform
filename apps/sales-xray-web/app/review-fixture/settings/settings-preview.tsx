"use client";

/**
 * Settings with the Leads fixture's fictional organisation, for screenshots:
 * `?section=lead-rules|stages|sources` opens Leads' own settings in their new home
 * (approved map, slice 5, 22 Oct 2026); any other section by its id.
 * `?section=team` and `?section=organisation` read a fictional organisation
 * (tutorial 09): members with roles, an invitation waiting, a verified email
 * domain; `&invite=1` shows inviting by email, `&switcher=open` the
 * workspace switcher (../_fixtures/organisation-fixture).
 * `?section=plan` shows Plan & usage with the plans fixture's billing and a
 * fictional analysis-time balance; `&billing=fail` keeps those reads failing.
 * `&screen=<slug>` opens a screen inside the section (settings-subscreens.ts).
 * `?section=selling&number=<step>` has the company number's set-up at that step
 * (choose, paper, have, ready, working, refused, live, legal, help, member);
 * `&screen=number` opens it.
 * `?section=stages&road=…` is the road with people on it (stages-fixture.ts);
 * `?section=sources&places=…` the places leads come from (sources-fixture.ts).
 * The pages about one person read own-pages-fixture.ts.
 */

import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";

import { AcquisitionShell } from "../../acquisition-shell";
import { useBillingAccount } from "../../billing/use-billing-account";
import type { CompanyNumber } from "../../leads/company-call-client";
import { SettingsSectionView } from "../../settings/sections";
import { SettingsShell } from "../../settings/settings-shell";
import { isSettingsSection } from "../../settings/settings-sections";
import { FixtureWorkspace } from "../leads/leads-preview";
import { fixtureBilling } from "../plans/fixture-billing";
import { OrganisationFixture } from "../_fixtures/organisation-fixture";
import { ownPagesFixture } from "./own-pages-fixture";
import { sourcesFixture } from "./sources-fixture";
import { stagesFixture } from "./stages-fixture";

// This preview is an organisation, which has no free trial (only a personal
// account has one): its Plan & usage reads the plans fixture without it.
const organisationBilling: typeof fixtureBilling = {
  ...fixtureBilling,
  async readMePlan() {
    const plan = await fixtureBilling.readMePlan();
    return plan.trial
      ? { ...plan, plan: { key: "trial", name: "Trial" }, trial: null }
      : plan;
  },
};

const PAPERS: CompanyNumber["papers"] = [
  { type: "gst", label: "GST certificate", name: null },
  { type: "udyam", label: "Udyam certificate", name: null },
  { type: "incorporation", label: "Certificate of Incorporation", name: null },
];
const NUMBERS: Record<string, Partial<CompanyNumber>> = {
  choose: {},
  paper: { step: "paper", kind: "new" },
  have: { step: "paper", kind: "have" },
  ready: { step: "ready", paper: { ...PAPERS[0], name: "gst.pdf" } },
  working: { step: "working", stage: 2 },
  refused: {
    step: "refused",
    reason:
      "The photo isn't clear enough. Add the PDF, or a photo of the whole page.",
  },
  live: { step: "live", stage: 4, number: "+912200000001" },
  legal: { step: "live", stage: 4, number: "+912200000001", legalWait: true },
  help: { step: "help" },
  member: { canManage: false },
};

/** A fictional company number at `?number=<step>`; nothing is sent. */
function companyNumberFixture(): boolean {
  if (typeof window === "undefined") return false;
  const step = new URLSearchParams(window.location.search).get("number");
  if (!step || !NUMBERS[step]) return false;
  const next = window.fetch.bind(window);
  const value: CompanyNumber = {
    available: true,
    canManage: true,
    step: "choose",
    stage: 0,
    kind: null,
    business: "Sample Traders Private Limited",
    paper: null,
    papers: PAPERS,
    number: null,
    reason: null,
    myMobile: "+919800000001",
    legalWait: false,
    ...NUMBERS[step],
  };
  window.fetch = async (input, init) => {
    const path = String(input instanceof Request ? input.url : input);
    if (path.endsWith("/v1/lead-desk/calling/number"))
      return Response.json(value);
    if (path.endsWith("/v1/lead-desk/calling"))
      return Response.json({ available: false });
    return next(input, init);
  };
  return true;
}

function Section() {
  useState(companyNumberFixture);
  useState(stagesFixture);
  useState(sourcesFixture);
  useState(ownPagesFixture);
  const query = useSearchParams();
  const id = query.get("section");
  // Plan & usage reads the plans fixture's billing; ?billing=fail leaves
  // every read to fail, to review the "not loaded" state.
  const fixture = id === "plan" && query.get("billing") !== "fail";
  const billing = useBillingAccount(fixture, organisationBilling);
  return (
    <AcquisitionShell
      authenticated
      homeHref="/"
      active="account"
      pageName="Settings"
      mobileFit={false}
    >
      <SettingsShell>
        {isSettingsSection(id) ? (
          <SettingsSectionView
            id={id}
            screen={query.get("screen") ?? undefined}
            billing={fixture ? billing : undefined}
          />
        ) : null}
      </SettingsShell>
    </AcquisitionShell>
  );
}

export function SettingsPreview() {
  return (
    <FixtureWorkspace>
      <Suspense fallback={null}>
        <OrganisationFixture>
          <Section />
        </OrganisationFixture>
      </Suspense>
    </FixtureWorkspace>
  );
}
