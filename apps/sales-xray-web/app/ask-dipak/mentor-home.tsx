"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../ds";
import { DsScope } from "../ds/scope";
import { notify } from "../notice-center";
import { useAiConsent } from "./ai-consent";
import { MentorComposer } from "./mentor-composer";
import { useWorkspaceAccess } from "../workspace-access";
import { retryLesson, useLesson } from "./lessons";
import { questionById, questionLabel, searchQuestions } from "./library";
import { setActive } from "./coaching-client";
import { setItem } from "./progress";
import { go } from "./nav";
import css from "./mentor.module.css";

const DIAGNOSIS = [
  [
    "हाँ, बात समझता हूँ लेकिन apply नहीं कर पाता।",
    "Theory समझना और live call में apply करना अलग है।",
  ],
  ["कभी-कभी भूल जाता हूँ।", "एक छोटा cue और next-call action रखें।"],
  [
    "अभी इस situation का मौका नहीं आया।",
    "Relevant opportunity आने पर ही practice assess करें।",
  ],
] as const;

/** The approved practice sequence remains separate from optional routed AI drafts. */
function MentorLesson({
  id,
  initialPicked,
}: {
  id: string;
  initialPicked?: number;
}) {
  const served = useLesson(id);
  const lesson = served.lesson;
  const [picked, setPicked] = useState<number | null>(initialPicked ?? null);
  const [compared, setCompared] = useState(false);
  const [diagnosis, setDiagnosis] = useState<number | null>(null);
  const [ended, setEnded] = useState(false);
  const [pinning, setPinning] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [deep, setDeep] = useState(false);
  useEffect(() => {
    if (served.status === "failed")
      notify({
        id: "ask-dipak-lesson",
        tone: "error",
        title: "Lesson is waiting to open",
        action: {
          label: "Retry",
          run: () => {
            void retryLesson(id);
          },
        },
      });
  }, [served.status, id]);
  if (!lesson)
    return (
      <div
        className={css.skeleton}
        aria-busy={served.status === "loading"}
        role="status"
      >
        {served.status === "loading"
          ? "Opening Dipak’s lesson…"
          : "Lesson is waiting to open. You can keep typing below."}
      </div>
    );
  const pin = async () => {
    if (pinning || pinned) return;
    setPinning(true);
    try {
      if (!(await setItem(id, "mission", true)))
        throw new Error("Mission was not saved");
      await setActive(id, true);
      setPinned(true);
    } catch {
      notify({
        id: "ask-dipak-pin",
        tone: "error",
        title: "Mission isn’t active yet",
        message:
          "You can keep up to five active missions. Open My missions to check, then try again.",
        action: { label: "My missions", run: () => go({ kind: "missions" }) },
      });
    } finally {
      setPinning(false);
    }
  };
  return (
    <article className={css.lesson}>
      <p className={css.source}>Ask Dipak · Approved stored lesson</p>
      <div className={css.answer}>{lesson.quick}</div>
      <div className={css.actions}>
        <Button
          data-sx-feature="askdipak_mentor_home_deep"
          type="button"
          onClick={() => setDeep((value) => !value)}
        >
          {deep ? "Hide deep lesson" : "Explain more"}
        </Button>
        <Button
          data-sx-feature="askdipak_mentor_home_full_lesson"
          type="button"
          onClick={() => go({ kind: "lesson", id })}
        >
          Full lesson
        </Button>
        {!ended && (
          <Button
            data-sx-feature="askdipak_mentor_home_end_practice"
            type="button"
            onClick={() => setEnded(true)}
          >
            End practice
          </Button>
        )}
      </div>
      {deep && (
        <div className={css.answer}>
          {lesson.deep.map((paragraph, index) => (
            <p key={index}>{paragraph}</p>
          ))}
        </div>
      )}
      {!ended && picked === null && (
        <section aria-label="Your turn" className={css.prompt}>
          <h3>अब आपकी बारी — आप क्या जवाब देंगे?</h3>
          <p>{lesson.scenario}</p>
          {lesson.options.map((option, index) => (
            <button
              data-sx-feature="askdipak_mentor_home_picked"
              className={css.option}
              type="button"
              key={index}
              onClick={() => setPicked(index)}
            >
              <span>{"ABC"[index]}.</span>
              {option[0]}
            </button>
          ))}
          <Button
            data-sx-feature="askdipak_mentor_home_skip_for_now"
            type="button"
            variant="ghost"
            onClick={() => setEnded(true)}
          >
            Skip for now
          </Button>
        </section>
      )}
      {picked !== null && (
        <section className={css.feedback} aria-label="Dipak’s feedback">
          <strong>Dipak की बात</strong>
          <p>{lesson.options[picked][1]}</p>
          <p>{lesson.options[picked][2]}</p>
          <Button
            data-sx-feature="askdipak_mentor_home_compared"
            type="button"
            onClick={() => setCompared((value) => !value)}
          >
            {compared ? "Hide comparisons" : "Compare other options"}
          </Button>
          {compared &&
            lesson.options.map((option, index) => (
              <p key={index}>
                {"ABC"[index]}. {option[1]} {option[2]}
              </p>
            ))}
        </section>
      )}
      {!ended && picked !== null && diagnosis === null && (
        <section className={css.prompt} aria-label="One follow-up question">
          <h3>क्या यह situation आपके साथ भी होती है?</h3>
          {DIAGNOSIS.map(([label], index) => (
            <button
              data-sx-feature="askdipak_mentor_home_diagnosis"
              type="button"
              className={css.option}
              key={label}
              onClick={() => setDiagnosis(index)}
            >
              {label}
            </button>
          ))}
          <Button
            data-sx-feature="askdipak_mentor_home_not_now"
            type="button"
            variant="ghost"
            onClick={() => setEnded(true)}
          >
            Not now
          </Button>
        </section>
      )}
      {diagnosis !== null && <p>{DIAGNOSIS[diagnosis][1]}</p>}
      {(ended || diagnosis !== null) && (
        <section className={css.prompt}>
          <h3>याद रखने वाली बात</h3>
          <p>{lesson.cue}</p>
          <h3>Next-call mission</h3>
          <p>{lesson.mission}</p>
          <Button
            data-sx-feature="askdipak_mentor_home_pin"
            type="button"
            onClick={() => void pin()}
            disabled={pinning || pinned}
          >
            {pinned ? "Mission pinned" : "Pin this mission"}
          </Button>
          <p className={css.hint}>
            Your own practice report is separate from observed call evidence.
          </p>
        </section>
      )}
    </article>
  );
}

export function MentorHome({
  initialLesson,
  initialPicked,
}: { initialLesson?: string; initialPicked?: number } = {}) {
  const root = useRef<HTMLElement>(null);
  const conversation = useRef<HTMLDivElement>(null);
  const aiResponse = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const node = root.current;
    if (!node) return;
    let scroller = node.parentElement;
    while (
      scroller &&
      !/auto|scroll/.test(getComputedStyle(scroller).overflowY)
    )
      scroller = scroller.parentElement;
    const panel = scroller;
    const fit = () => {
      const bottom = Math.min(
        panel?.getBoundingClientRect().bottom ?? window.innerHeight,
        (window.visualViewport?.height ?? window.innerHeight) +
          (window.visualViewport?.offsetTop ?? 0),
      );
      node.style.setProperty(
        "--mentor-height",
        `${Math.max(280, bottom - node.getBoundingClientRect().top - 64)}px`,
      );
    };
    fit();
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    if (panel) observer?.observe(panel);
    window.addEventListener("resize", fit);
    window.visualViewport?.addEventListener("resize", fit);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", fit);
      window.visualViewport?.removeEventListener("resize", fit);
    };
  }, []);
  const [question, setQuestion] = useState("");
  const [draft, setDraft] = useState("");
  const [selected, setSelected] = useState<string | null>(
    initialLesson ?? null,
  );
  const [matches, setMatches] = useState<readonly string[]>([]);
  const [aiAvailable, setAiAvailable] = useState(false);
  const [aiMode, setAiMode] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiAnswer, setAiAnswer] = useState<string | null>(null);
  useLayoutEffect(() => {
    const panel = conversation.current;
    if (!panel) return;
    if (!aiAnswer) {
      panel.scrollTop = 0;
      return;
    }
    const answer = aiResponse.current;
    if (!answer) return;
    const reveal = () => {
      panel.scrollTop +=
        answer.getBoundingClientRect().top - panel.getBoundingClientRect().top;
    };
    reveal();
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(reveal);
    observer?.observe(panel);
    return () => observer?.disconnect();
  }, [aiAnswer]);
  const generation = useRef(0);
  const sending = useRef(false);
  const consent = useAiConsent(useWorkspaceAccess()?.context?.personId ?? "");
  const aiRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/v1/sales-xray/ask-dipak/mentor", {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (response.ok) {
          const body = await response.json();
          if (!controller.signal.aborted) setAiAvailable(body.enabled === true);
        }
      })
      .catch(() => {});
    return () => {
      controller.abort();
      aiRequest.current?.abort();
      generation.current += 1;
    };
  }, []);
  const send = async (text: string) => {
    if (sending.current) return;
    if (aiMode && aiAvailable && consent.hold(() => void send(text))) return;
    setDraft("");
    setAiAnswer(null);
    if (aiMode && aiAvailable) {
      sending.current = true;
      setAiBusy(true);
      setQuestion(text);
      const current = ++generation.current;
      const controller = new AbortController();
      aiRequest.current = controller;
      try {
        const response = await fetch("/v1/sales-xray/ask-dipak/mentor", {
          signal: controller.signal,
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({ question: text, lesson_id: selected }),
        });
        if (!response.ok) throw new Error("Draft unavailable");
        const body = await response.json();
        if (generation.current !== current) return;
        if (body.enabled !== true) {
          setAiAvailable(false);
          setAiMode(false);
        }
        if (
          body.enabled === true &&
          typeof body.answer === "string" &&
          body.draft === true
        ) {
          setAiAnswer(body.answer);
          return;
        }
      } catch {
        if (!controller.signal.aborted && generation.current === current)
          notify({
            id: "ask-dipak-ai",
            tone: "error",
            title: "AI draft is unavailable",
            message: "You can still use the approved lessons.",
          });
      } finally {
        aiRequest.current = null;
        sending.current = false;
        if (generation.current === current) setAiBusy(false);
      }
      if (generation.current !== current) return;
    }
    setQuestion(text);
    const exact =
      questionById(text.toUpperCase()) ??
      searchQuestions(text).find(
        (item) => item.title.toLowerCase() === text.toLowerCase(),
      );
    const found = exact ? [exact] : searchQuestions(text);
    // A related lesson is not presented as a generated answer to an arbitrary situation.
    setSelected(exact?.id ?? (found.length === 1 ? found[0].id : null));
    setMatches(found.slice(0, 3).map((item) => item.id));
  };
  return (
    <DsScope>
      <section
        ref={root}
        className={css.mentor}
        aria-label="Interactive sales mentor"
      >
        {!selected && !question && (
          <p className={css.title}>आज किस चीज़ में मदद चाहिए?</p>
        )}
        <p className={css.hint}>
          Dipak’s approved lessons, not live replies. Practice resets on
          leaving.
        </p>
        {aiAvailable && (
          <div className={css.actions}>
            <Button
              data-sx-feature="askdipak_mentor_home_ai_mode"
              type="button"
              disabled={aiBusy}
              aria-pressed={aiMode}
              onClick={() => {
                setAiMode((value) => !value);
                setAiAnswer(null);
              }}
            >
              {aiMode ? "Use approved lessons" : "Use AI drafts"}
            </Button>
            <span className={css.hint}>
              AI drafts are separate from Dipak’s approved lessons.
            </span>
          </div>
        )}
        <div ref={conversation} className={css.conversation}>
          {question && <p className={css.user}>{question}</p>}
          {aiAnswer && (
            <article
              ref={aiResponse}
              className={css.lesson}
              aria-label="AI draft"
            >
              <p className={css.source}>AI draft · Not reviewed by Dipak</p>
              <div className={css.answer} style={{ whiteSpace: "pre-wrap" }}>
                {aiAnswer}
              </div>
            </article>
          )}
          {aiBusy && <p role="status">Preparing an AI draft…</p>}
          {!aiAnswer &&
            !aiBusy &&
            (selected ? (
              <MentorLesson
                key={selected + question}
                id={selected}
                initialPicked={initialPicked}
              />
            ) : question ? (
              <div className={css.prompt}>
                <p>
                  {matches.length
                    ? "Which approved lesson matches your situation?"
                    : "I couldn’t find an approved lesson for this question. Try a sales topic such as price, trust or closing."}
                </p>
                {matches.map((id) => (
                  <button
                    data-sx-feature="askdipak_mentor_home_activate"
                    type="button"
                    key={id}
                    className={css.option}
                    onClick={() => setSelected(id)}
                  >
                    {questionLabel(questionById(id)!)}
                  </button>
                ))}
              </div>
            ) : (
              <div className={css.actions}>
                {["PB03", "DM02", "OB03"].map((id) => (
                  <Button
                    data-sx-feature="askdipak_mentor_home_question"
                    type="button"
                    key={id}
                    onClick={() => {
                      setQuestion(questionLabel(questionById(id)!));
                      setSelected(id);
                      setMatches([]);
                    }}
                  >
                    {questionLabel(questionById(id)!)}
                  </Button>
                ))}
              </div>
            ))}
          {(selected || question) && (
            <Button
              data-sx-feature="askdipak_mentor_home_new_question"
              type="button"
              variant="ghost"
              disabled={aiBusy}
              onClick={() => {
                setAiAnswer(null);
                setSelected(null);
                setQuestion("");
                setMatches([]);
              }}
            >
              New question
            </Button>
          )}
        </div>
        <MentorComposer
          value={draft}
          onChange={setDraft}
          onSend={(text) => void send(text)}
          busy={aiBusy}
        />
        {consent.sheet}
      </section>
    </DsScope>
  );
}
