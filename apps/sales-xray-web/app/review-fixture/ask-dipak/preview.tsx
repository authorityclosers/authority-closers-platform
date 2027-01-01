"use client";

/**
 * Ask Dipak for screenshots on the dev workbench and GitHub (wb-ci
 * --visual): Dipak's own library, with fictional progress (two lessons
 * saved, one mission marked) answered in the browser. Only the lessons
 * themselves are read from the dev API, as the real page reads them.
 */

import { useSearchParams } from "next/navigation";
import { useState } from "react";

import { AcquisitionShell } from "../../acquisition-shell";
import { AskDipakName } from "../../ask-dipak/ask-dipak-page";
import { AskDipakView } from "../../ask-dipak/ask-dipak-view";
import { MentorHome } from "../../ask-dipak/mentor-home";
import { CombinedCheckin } from "../../ask-dipak/combined-checkin";
import { primeLessons } from "../../ask-dipak/lessons";
import mentorLesson from "./mentor-lesson.json";
import type { Lesson } from "../../ask-dipak/library";
import { COPY } from "../../ask-dipak/copy";
import { VIDEOS_PATH } from "../../ask-dipak/lesson-videos";
import { LESSON_PATH } from "../../ask-dipak/lessons";
import { PROGRESS_PATH, loadProgress } from "../../ask-dipak/progress";
import { WorkspaceAccessContext } from "../../workspace-access";
import { sampleBrain } from "./sample-brain";
import { sampleChats } from "./sample-chats";
import { samplePractice } from "./sample-practice";
import { sampleTraining, sampleYes } from "./sample-training";

const SELLER = "00000000-0000-4000-8000-000000000002";
const TENANT = "00000000-0000-4000-8000-000000000004";
const SESSION = "00000000-0000-4000-8000-000000000005";

const PROGRESS = { saved: ["PB03", "DM02"], missions: ["DM02"] };

/** The coaching API's answers for the Coach's desk (fictional: one active
 * mission, one call waiting for the seller's word; &checkin=0 answers it). */
const COACH = "/v1/sales-xray/ask-dipak";

async function growth(real: typeof fetch) {
  // The mission line is Dipak's own, read from the dev API's lesson.
  let mission: string | null = null;
  try {
    const answer = await real(`${LESSON_PATH}/DM02`, {
      credentials: "same-origin",
    });
    const body = (await answer.json()) as {
      lesson?: { next_call_mission?: string };
    };
    mission = body.lesson?.next_call_mission ?? null;
  } catch {
    mission = null;
  }
  return {
    max_active: 5,
    active: ["DM02"],
    missions: [
      {
        question_id: "DM02",
        title: "Partner question",
        mission,
        active: true,
        ticked: true,
        done_calls: 6,
        partly_calls: 1,
        not_done_calls: 1,
      },
    ],
  };
}

const json = (value: unknown) =>
  new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

function install() {
  if (typeof window === "undefined") return true;
  const mentor = new URLSearchParams(window.location.search).get("mentor");
  if (mentor && mentor !== "loading")
    primeLessons({ PG01: mentorLesson as unknown as Lesson });
  const real = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const path = url.replace(/^https?:\/\/[^/]+/, "").split("?")[0];
    if (path === `${COACH}/mentor`) {
      const enabled =
        new URLSearchParams(window.location.search).get("ai") === "1";
      return json(
        init?.method === "POST" && enabled
          ? {
              enabled: true,
              draft: true,
              answer:
                "Synthetic AI draft: practise the approved lesson on your next suitable call.",
              lesson_ids: ["PG01"],
            }
          : { enabled },
      );
    }
    // Founders Brain with made-up answers, saved for this visit only.
    if (path.startsWith("/v1/sales-xray/founders-brain")) {
      await new Promise((done) => setTimeout(done, 250));
      const yes = sampleYes(path, init);
      if (yes !== undefined) return json(yes);
      return json(sampleBrain(path, init, url.split("?")[1]));
    }
    // A made-up new seller's week (&train=…).
    if (path.startsWith("/v1/sales-xray/seller-path"))
      return json(sampleTraining(path, init));
    const practice = samplePractice(
      path,
      init,
      new URLSearchParams(window.location.search),
    );
    if (practice !== undefined) return json(practice);
    if (path.startsWith(`${COACH}/conversations`)) {
      const chat = new URLSearchParams(window.location.search).get("chat");
      if (chat === "1") return real(input, init);
      if (chat !== "none") {
        const answer = await sampleChats(
          path.slice(`${COACH}/conversations`.length),
          init,
        );
        if (answer) return json(answer);
      }
      return path === `${COACH}/conversations`
        ? json({ conversations: [] })
        : new Response(
            JSON.stringify({
              detail:
                "Use the chat acceptance fixture with its disposable API.",
            }),
            { status: 404 },
          );
    }
    if (path === PROGRESS_PATH)
      return new Response(JSON.stringify({ ...PROGRESS, missions_done: 1 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    if (mentor === "loading" && path.startsWith(LESSON_PATH))
      return new Promise<Response>(() => {});
    if (mentor && path === `${COACH}/calls/review-call/check`)
      return json({
        missions: [
          {
            question_id: "DM02",
            title: "Ask who else decides",
            mission: mentorLesson.mission,
            answer: null,
          },
          {
            question_id: "PG01",
            title: "Ask one more question before you explain",
            mission: mentorLesson.mission,
            answer: null,
          },
        ],
      });
    if (path === `${COACH}/growth`) return json(await growth(real));
    if (path === `${COACH}/calls`) {
      const waiting =
        new URLSearchParams(window.location.search).get("checkin") !== "0";
      return json({
        active: [{ question_id: "DM02", title: "Partner question" }],
        calls: [
          {
            call_id: "sample-call",
            lead_name: "Sample lead",
            called_at: "2026-11-17T11:30:00+05:30",
            answered: waiting ? [] : ["DM02"],
            waiting: waiting ? ["DM02"] : [],
          },
        ],
      });
    }
    // Dipak's lessons come from the dev API itself (16 Nov 2026).
    if (path.startsWith(LESSON_PATH)) return real(input, init);
    // ?video=1: the approved lesson videos of the dev API too, for the player's shots.
    if (
      path === VIDEOS_PATH &&
      new URLSearchParams(window.location.search).get("video") === "1"
    )
      return real(input, init);
    if (path.startsWith("/v1/"))
      return new Response(JSON.stringify({ detail: "Sample data only." }), {
        status: 404,
      });
    return real(input, init);
  };
  void loadProgress();
  return true;
}

export function AskDipakFixture({ pick }: { pick: string | null }) {
  useState(install);
  const params = useSearchParams();
  const mentor = params.get("mentor");
  return (
    <WorkspaceAccessContext.Provider
      value={{
        status: "ready",
        authenticated: true,
        context: { personId: SELLER, sessionId: SESSION, tenantId: TENANT },
        workspaces: [
          {
            tenant_id: TENANT,
            kind: "organisation",
            name: "Fictional workspace",
            // &role=owner shows what an owner sees.
            role: params.get("role") === "owner" ? "owner" : "member",
            sales_xray_enabled: true,
          },
        ],
        retry: () => {},
      }}
    >
      <AcquisitionShell authenticated active="ask" pageName={COPY.title}>
        <AskDipakName />
        {mentor ? (
          mentor === "checkin" ? (
            <CombinedCheckin callId="review-call" />
          ) : (
            <MentorHome
              initialLesson={mentor === "empty" ? undefined : "PG01"}
              initialPicked={mentor === "feedback" ? 0 : undefined}
            />
          )
        ) : (
          <AskDipakView
            initial={
              pick
                ? { picked: { [pick]: 1 }, deep: { [pick]: true } }
                : undefined
            }
          />
        )}
      </AcquisitionShell>
    </WorkspaceAccessContext.Provider>
  );
}
