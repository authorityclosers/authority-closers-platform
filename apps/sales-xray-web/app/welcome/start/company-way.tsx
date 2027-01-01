"use client";

/**
 * A new company from its name to its first leads, as one way: the name, what
 * we find (start-flow.tsx), Founders Brain, then what it sells and the first
 * lead (company-flow.tsx). The server says where it stands, so any device goes
 * on at the same step. A company from before this opens straight at the last
 * part, as it always did.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import {
  CompanyFlow,
  HOME,
  type CompanyFlowProps,
  type Screen,
} from "../company/company-flow";
import { brainWho } from "../../ask-dipak/brain-kept";
import { readMyCompanies } from "../../companies/my-companies";
import { ASKS_KEY } from "../../dashboard/home-shape";
import type { Sender } from "../company/company-client";
import { goStep, readStart, type Start } from "./start-client";
import { StartFlow, StartWaiting } from "./start-flow";

type At = "found" | "brain" | "leads";
type Place = { sxStart?: unknown } | null;
const stoodAt = (): At | null => {
  const at = (window.history.state as Place)?.sxStart;
  return at === "found" || at === "brain" || at === "leads" ? at : null;
};

/** Home draws what it was asked last (what-you-sell.tsx), so its card with the
 *  way back here stands there from its first paint. The server says it too. */
function askAtHome(sender: Sender | null) {
  const who = brainWho(sender);
  if (!who) return;
  try {
    window.localStorage.setItem(
      ASKS_KEY,
      JSON.stringify({ who, ask: "Finish setting up your company" }),
    );
  } catch {
    // Not kept: the card comes with the next visit's read.
  }
}

export function CompanyWay({
  address,
  test,
  ...flow
}: CompanyFlowProps &
  Readonly<{
    /** The website that was typed as the name, or the one of their work mail. */
    address: string | null;
    /** Known from the page before; else it is read. */
    test?: boolean;
  }>) {
  const asking = flow.naming === null;
  const [start, setStart] = useState<Start | null>(null);
  const [failed, setFailed] = useState(false);
  const [at, setAt] = useState<At>("found");
  const [marked, setMarked] = useState(false);
  const tenantId = flow.sender?.tenantId;

  useEffect(() => {
    if (!asking) return;
    const controller = new AbortController();
    readStart(controller.signal)
      .then((found) => {
        if (controller.signal.aborted) return;
        const step = found.step;
        const first: At =
          step === "found"
            ? "found"
            : step === "brain"
              ? stoodAt() === "found"
                ? "found"
                : "brain"
              : step === "leads"
                ? (stoodAt() ?? "leads")
                : "leads";
        setAt(first);
        window.history.replaceState(
          { ...window.history.state, sxStart: first },
          "",
        );
        setStart(found);
      })
      .catch(() => {
        // The last part reads for itself and says what is wrong.
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [asking]);

  useEffect(() => {
    if (!asking || test !== undefined || !tenantId) return;
    let gone = false;
    void readMyCompanies()
      .then(({ companies }) => {
        if (!gone)
          setMarked(
            companies.some((each) => each.id === tenantId && each.test),
          );
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [asking, tenantId, test]);

  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      const place = (event.state as Place)?.sxStart;
      if (place === "found" || place === "brain" || place === "leads")
        setAt(place);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const go = useCallback((next: At) => {
    window.history.pushState(
      { ...window.history.state, sxStart: next, sxCompany: undefined },
      "",
    );
    setAt(next);
  }, []);

  const isTest = test ?? marked;
  const followed = start?.step != null;
  // The first page of it says so once the way is behind them.
  const finished = useRef(false);
  const seen = (
    screen: Screen,
    profile: Parameters<NonNullable<CompanyFlowProps["onScreen"]>>[1],
  ) => {
    flow.onScreen?.(screen, profile);
    if (screen === "ready" && followed && !finished.current) {
      finished.current = true;
      void goStep("done", flow.sender).catch(() => {
        finished.current = false;
      });
    }
  };

  if (asking && start === null && !failed) return <StartWaiting />;
  if (asking && start && followed && at !== "leads" && start.step !== "done")
    return (
      <StartFlow
        start={start}
        onStart={setStart}
        screen={at}
        onScreen={go}
        name={flow.name}
        address={address}
        test={isTest}
        sender={flow.sender ?? null}
        onLeave={() => {
          askAtHome(flow.sender ?? null);
          flow.onLeave("skipped", HOME);
        }}
      />
    );
  return (
    <CompanyFlow
      {...flow}
      test={flow.naming?.test ? false : isTest}
      part={asking && followed && start?.step !== "done" ? "4 of 4" : undefined}
      onName={
        asking && followed && start?.step !== "done"
          ? () => go("brain")
          : flow.onName
      }
      onScreen={seen}
    />
  );
}
