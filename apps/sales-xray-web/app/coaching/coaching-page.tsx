"use client";

import { FileSearch, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

import { AcquisitionShell } from "../acquisition-shell";
import {
  Button,
  Empty,
  kitStyles,
  PageHeader,
  Panel,
  QueryTabs,
} from "../ui/kit";
import { StandaloneStudio } from "../standalone-studio";
import { useWorkspaceAccess } from "../workspace-access";
import { CallCoachingStory } from "./call-coaching";
import {
  isCallCoaching,
  isTeamCoaching,
  readCoaching,
  requestedCall,
  type CoachingResult,
} from "./coaching-read";
import { PAGE } from "./coaching-copy";
import { callDate } from "./coaching-ui";
import { TeamCoachingStory } from "./team-coaching";
import { teamCoachingFor, useTeamCoachingHere } from "./team-coaching-access";
import { CoachingSkeleton } from "./coaching-skeleton";
import { CoachingStory } from "./my-coaching";
import { requestedSkill, type RequestedSkill } from "./focus-request";
import { GuideEntry } from "./guide/guide-entry";
import styles from "./coaching.module.css";

export { CoachingSkeleton, CoachingStory };

export function CoachingResultBody({
  result,
  callId,
  requestedFocus,
  retry,
  readOnly = false,
}: {
  result: CoachingResult | null;
  callId: string | null;
  requestedFocus?: RequestedSkill;
  retry: () => void;
  readOnly?: boolean;
}) {
  const data = result?.data;
  // Not made yet: said once, with the one way on; no alert, nothing to retry.
  const notYet = result?.data === null && result.notYet === true;
  return (
    <>
      {data ? (
        isCallCoaching(data) ? (
          <CallCoachingStory coaching={data} />
        ) : isTeamCoaching(data) ? (
          <TeamCoachingStory coaching={data} />
        ) : (
          <CoachingStory
            coaching={data}
            requestedFocus={requestedFocus}
            readOnly={readOnly}
          />
        )
      ) : result?.error ? (
        <Panel title="Coaching">
          <Empty
            data-sx-feature="coaching_result_body_failed_open"
            icon={FileSearch}
            title={notYet ? PAGE.notYet : PAGE.failed}
            text={notYet ? PAGE.notYetText : PAGE.failedText}
            action={{
              href: callId ? `/analysis/calls/${callId}` : "/analysis/calls",
              label: callId ? PAGE.openCall : PAGE.openCalls,
            }}
          />
        </Panel>
      ) : (
        <CoachingSkeleton />
      )}
      {result?.error && !notYet ? (
        <aside className={styles.error} role="alert">
          <p>{result.error}</p>
          <div className={styles.actions}>
            <Button
              data-sx-feature="coaching_result_body_try_again"
              onClick={retry}
            >
              <RefreshCw size={14} aria-hidden="true" />
              Try again
            </Button>
          </div>
        </aside>
      ) : null}
    </>
  );
}

function AccountCoaching({
  personId,
  tenantId,
  sessionId,
  requestedFocus,
  callId,
  initialResult,
  invalidCall,
  team,
  sharedPersonId,
}: {
  personId: string;
  tenantId: string;
  sessionId: string;
  requestedFocus?: RequestedSkill;
  callId: string | null;
  initialResult: CoachingResult | null;
  invalidCall: boolean;
  team: boolean;
  sharedPersonId: string | null;
}) {
  const [result, setResult] = useState<CoachingResult | null>(initialResult);
  const target = team
    ? "team"
    : sharedPersonId
      ? `person:${sharedPersonId}`
      : callId;
  // Another rep's view belongs to that rep; every other view is the viewer's.
  const owner = sharedPersonId ?? personId;
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (invalidCall) return;
    if (attempt === 0 && initialResult !== null) return;
    const controller = new AbortController();
    void readCoaching(target, {
      signal: controller.signal,
    }).then((view) => {
      if (controller.signal.aborted) return;
      if (
        view.data &&
        (view.data.person_id !== owner ||
          view.data.tenant_id !== tenantId ||
          (view.data.session_id != null && view.data.session_id !== sessionId))
      )
        setResult({ data: null, error: PAGE.workspaceChanged });
      else setResult(view);
    });
    return () => controller.abort();
  }, [attempt, owner, target, tenantId, sessionId, initialResult, invalidCall]);
  return (
    <CoachingResultBody
      result={result}
      callId={callId}
      requestedFocus={requestedFocus}
      readOnly={sharedPersonId !== null}
      retry={() => {
        if (!invalidCall) setResult(null);
        setAttempt((value) => value + 1);
      }}
    />
  );
}

export function CoachingPage({
  requestedFocus,
  callId = null,
  initialResult = null,
  invalidCall = false,
  team: teamAsked = false,
  sharedPersonId: sharedAsked = null,
}: {
  requestedFocus?: RequestedSkill;
  callId?: string | null;
  initialResult?: CoachingResult | null;
  invalidCall?: boolean;
  team?: boolean;
  /** Another rep's coaching: a fictional AC Sandbox rep for its importer. */
  sharedPersonId?: string | null;
} = {}) {
  const access = useWorkspaceAccess();
  // Team coaching, and a teammate's, only where the server answers it
  // (team-coaching-access.ts): anyone else asking for them, a seller or a
  // manager following a link, gets their own coaching and no 403.
  const teamCoaching = useTeamCoachingHere() !== false;
  const team = teamAsked && teamCoaching;
  const sharedPersonId = teamCoaching ? sharedAsked : null;
  const ready =
    access?.status === "ready" && access.authenticated && access.context;
  const scope = ready
    ? JSON.stringify([ready.personId, ready.tenantId, ready.sessionId])
    : null;
  const [seedScope, setSeedScope] = useState<string | null>(scope);
  if (scope !== null && seedScope === null) setSeedScope(scope);
  const seed =
    initialResult &&
    team === teamAsked &&
    sharedPersonId === sharedAsked &&
    (!seedScope || seedScope === scope) &&
    (!ready ||
      !initialResult.data ||
      (initialResult.data.person_id === (sharedPersonId ?? ready.personId) &&
        initialResult.data.tenant_id === ready.tenantId &&
        (!initialResult.data.session_id ||
          initialResult.data.session_id === ready.sessionId)))
      ? initialResult
      : null;
  const authenticated =
    access?.authenticated === true ||
    ((!access || access.status === "loading") && !!seed?.data);
  const awaitingAccess = !access || access.status === "loading";
  const workspace = ready
    ? access?.workspaces?.find((item) => item.tenant_id === ready.tenantId)
    : undefined;
  // A hint only: the server decides Team access on every read.
  const showTeam = team || teamCoachingFor(workspace) === true;
  const seededCall =
    callId && seed?.data && isCallCoaching(seed.data) ? seed.data : null;
  const seededPerson =
    sharedPersonId &&
    seed?.data &&
    !isCallCoaching(seed.data) &&
    !isTeamCoaching(seed.data)
      ? seed.data
      : null;
  const sandbox = seed?.data?.sandbox === true;
  return (
    <AcquisitionShell
      authenticated={authenticated}
      loading={awaitingAccess && !seed}
    >
      <div className={styles.root}>
        {callId || sharedPersonId ? (
          <PageHeader
            data-sx-feature="coaching_main_back"
            title={callId ? PAGE.call : (seededPerson?.person_name ?? PAGE.rep)}
            context={
              callId
                ? [
                    seededCall?.call_label ?? PAGE.callContext,
                    seededCall?.focus
                      ? callDate(seededCall.focus.selected_at)
                      : "",
                  ]
                : sandbox
                  ? [...PAGE.sandboxRep]
                  : [PAGE.sharedRep]
            }
            back={
              sharedPersonId || sandbox
                ? { href: "/coaching?view=team", label: PAGE.backToTeam }
                : {
                    href: `/analysis/calls/${callId}`,
                    label: PAGE.backToReport,
                  }
            }
            actions={
              callId ? (
                <Link
                  data-sx-feature="coaching_main_coaching_open"
                  className={kitStyles.button}
                  href="/coaching"
                >
                  {PAGE.mine}
                </Link>
              ) : undefined
            }
          />
        ) : (
          // The bar names the page and the tabs name its part: this heading
          // is for screen readers.
          <h1 className={styles.srOnly}>{team ? PAGE.team : PAGE.mine}</h1>
        )}
        {team && sandbox ? (
          <p className={styles.note}>{PAGE.sandboxTeam.join(" · ")}</p>
        ) : null}
        {!callId && !sharedPersonId && showTeam ? (
          <QueryTabs
            data-sx-feature="coaching_main_sections"
            telemetryValues={["me", "team"]}
            base="/coaching"
            param="view"
            current={team ? "team" : "me"}
            items={[
              { key: "me", label: PAGE.mine },
              { key: "team", label: PAGE.tabTeam },
            ]}
          />
        ) : null}
        {/* Dipak's answers: draws nothing until his content is loaded. */}
        {!callId && !sharedPersonId && !team ? <GuideEntry /> : null}
        {ready ? (
          <AccountCoaching
            key={JSON.stringify([scope, callId, team, sharedPersonId, seed])}
            personId={ready.personId}
            tenantId={ready.tenantId}
            sessionId={ready.sessionId}
            requestedFocus={requestedFocus}
            callId={callId}
            initialResult={seed}
            invalidCall={invalidCall}
            team={team}
            sharedPersonId={sharedPersonId}
          />
        ) : awaitingAccess ? (
          <CoachingResultBody
            result={seed}
            callId={callId}
            requestedFocus={requestedFocus}
            readOnly={sharedPersonId !== null}
            retry={() => access?.retry()}
          />
        ) : (
          <Panel title="Coaching">
            <Empty
              data-sx-feature="coaching_main_empty_open"
              icon={FileSearch}
              title={
                access.authenticated === false
                  ? PAGE.signIn
                  : PAGE.chooseWorkspace
              }
              text={PAGE.signInText}
              action={
                access.authenticated === false
                  ? { href: "/login", label: PAGE.signInAction }
                  : undefined
              }
            />
          </Panel>
        )}
      </div>
    </AcquisitionShell>
  );
}

/** Static preview and local checks use the same single read; hosted pages arrive with server data. */
export function CoachingRoute({
  initialResult = null,
  initialCallId = null,
  initialTeam = false,
  initialPerson = null,
}: {
  initialResult?: CoachingResult | null;
  initialCallId?: string | null;
  initialTeam?: boolean;
  initialPerson?: string | null;
} = {}) {
  const access = useWorkspaceAccess();
  const query = useSearchParams();
  const callId = requestedCall(query.get("call"));
  const person = callId ? null : requestedCall(query.get("person"));
  const team = !callId && !person && query.get("view") === "team";
  const invalidCall =
    (query.has("call") && (!callId || query.getAll("call").length !== 1)) ||
    (!callId &&
      query.has("person") &&
      (!person || query.getAll("person").length !== 1));
  const seed = invalidCall
    ? ({
        data: null,
        error: query.has("call") ? PAGE.badCallLink : PAGE.badTeamLink,
      } as const)
    : callId === initialCallId &&
        team === initialTeam &&
        person === initialPerson
      ? initialResult
      : null;
  const page = (
    <CoachingPage
      callId={callId}
      initialResult={seed}
      invalidCall={invalidCall}
      team={team}
      sharedPersonId={person}
      requestedFocus={requestedSkill(query.get("focus"))}
    />
  );
  return access ? page : <StandaloneStudio>{page}</StandaloneStudio>;
}
