"use client";

/**
 * What a list is for, its own word for one of its people, and who may open it
 * (Settings, Lead stages). The first list is always Sales, so it asks nothing.
 * A new purpose says first how many people leave the sales numbers, or join
 * them, and what won money goes with them.
 */

import { Check, Plus } from "lucide-react";
import { useEffect, useState } from "react";

import { displayName } from "../../display-name";
import {
  ago,
  commandId,
  LeadsError,
  readBulkJobs,
  type BulkJob,
} from "../../leads/leads-client";
import {
  changePipeline,
  createPipeline,
  previewPurpose,
  type PipelineView,
  type PipelinesView,
  type PurposePreview,
} from "../../leads/journey/journey-client";
import {
  isSales,
  PURPOSES,
  purposeOf,
  salesNumbersWords,
  WORD_MOST,
  type Purpose,
} from "../../leads/lists/lists";
import sheetStyles from "../../leads/lists/list-sheets.module.css";
import {
  heldStages,
  NumbersNote,
  OwnersLine,
  StageMap,
} from "../../leads/lists/stage-map";
import {
  failWords,
  tellJob,
  undoJob,
  UNDONE_EVENT,
} from "../../leads/manage-bar";
import { forgetPipelines } from "../../leads/use-pipelines";
import { notify } from "../../notice-center";
import { Avatar, Button, controlChoiceValue, Field } from "../../ui/kit";
import { Sheet } from "../../ui/sheet";
import { readMembers, type OrgMember } from "../organisation-api";
import styles from "./list-purpose.module.css";

type Person = Extract<OrgMember, { status: "active" }>;
const MANAGES = new Set<string>(["owner", "admin", "manager"]);
const nameOf = (person: Person) =>
  displayName(person.name || person.email || "A teammate");

/** Who may need a list opened for them: owners and managers open every one. */
export function useTeam(ready: boolean): readonly Person[] | null {
  const [team, setTeam] = useState<readonly Person[] | null>(null);
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    readMembers(controller.signal).then(
      (members) =>
        setTeam(
          members.filter(
            (one): one is Person =>
              one.status === "active" && !MANAGES.has(one.role),
          ),
        ),
      () => {
        if (!controller.signal.aborted) setTeam([]);
      },
    );
    return () => controller.abort();
  }, [ready]);
  return team;
}

function PurposeChips({
  value,
  disabled = false,
  onPick,
}: {
  value: Purpose;
  disabled?: boolean;
  onPick: (purpose: Purpose) => void;
}) {
  return (
    <div
      className={sheetStyles.chips}
      role="radiogroup"
      aria-label="What is this list for?"
    >
      {PURPOSES.map((item) => (
        <button
          key={item.key}
          type="button"
          role="radio"
          aria-checked={value === item.key}
          className={sheetStyles.chip}
          data-sx-feature="org_list_purpose"
          data-sx-value={controlChoiceValue(
            ["sales", "partners", "suppliers", "experts", "other"],
            item.key,
          )}
          disabled={disabled}
          onClick={() => {
            if (value !== item.key) onPick(item.key);
          }}
        >
          {item.name}
        </button>
      ))}
    </div>
  );
}

function PeoplePick({
  team,
  people,
  onToggle,
}: {
  team: readonly Person[] | null;
  people: ReadonlySet<string>;
  onToggle: (personId: string) => void;
}) {
  return (
    <div className={styles.part} role="group" aria-label="Who can open it">
      <span className={sheetStyles.label}>Who can open it</span>
      <p className={styles.always}>Owners and managers always can.</p>
      {team?.length ? (
        <div className={sheetStyles.chips}>
          {team.map((person) => {
            const on = people.has(person.personId);
            return (
              <button
                key={person.personId}
                type="button"
                aria-pressed={on}
                className={`${sheetStyles.chip} ${styles.person}`}
                data-sx-feature="org_list_person"
                onClick={() => onToggle(person.personId)}
              >
                <Avatar
                  name={nameOf(person)}
                  photoUrl={`/v1/people/${encodeURIComponent(person.personId)}/photo`}
                  size={24}
                />
                {nameOf(person)}
                {/* Its room is kept, so a tap moves nothing. */}
                <Check
                  size={16}
                  aria-hidden="true"
                  className={styles.tick}
                  data-on={on ? "" : undefined}
                />
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

/** The change, said before it is made. */
function PurposeSheet({
  open,
  list,
  purpose,
  first,
  onClose,
  onSaved,
}: {
  open: boolean;
  list: PipelineView;
  purpose: Purpose;
  first: PurposePreview;
  onClose: () => void;
  onSaved: (next: PipelinesView) => void;
}) {
  const [preview, setPreview] = useState(first);
  const [places, setPlaces] = useState<Record<string, string>>({});
  const [letOpen, setLetOpen] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [command] = useState(commandId);
  const name = PURPOSES.find((item) => item.key === purpose)!.name;
  const change = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      onSaved(
        await savePurpose(list, purpose, preview, {
          command,
          places,
          letOpen,
        }),
      );
    } catch (reason) {
      setError(failWords(reason, "Check your connection and try again."));
      // The list changed meanwhile: its new numbers are said first.
      if (reason instanceof LeadsError && reason.status === 409)
        await previewPurpose(list.key, { purpose }).then(
          setPreview,
          () => undefined,
        );
      setBusy(false);
    }
  };
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={`Change ${list.name} to ${name}`}
      wide="center"
      data-sx-feature="org_list_purpose_sheet"
      footer={
        <span className={sheetStyles.actions}>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="primary"
            data-sx-feature="org_list_purpose_change"
            onClick={() => void change()}
            disabled={busy}
          >
            {busy ? "Changing…" : "Change"}
          </Button>
        </span>
      }
    >
      <div className={sheetStyles.sheet}>
        <NumbersNote
          lines={salesNumbersWords({
            leaving:
              !preview.joins && isSales(list.purpose) ? preview.people : 0,
            joining: preview.joins ? preview.people : 0,
            won: preview.won,
            amount: preview.amount,
          })}
        />
        {heldStages(preview.stages_to_map).length ? (
          <section className={sheetStyles.part}>
            <h3>Where they go</h3>
            <StageMap
              stages={preview.stages_to_map}
              targets={preview.targets}
              places={places}
              onPlace={(row, stage) =>
                setPlaces((now) => ({ ...now, [row]: stage }))
              }
            />
          </section>
        ) : null}
        <OwnersLine
          owners={preview.owners_without_access}
          list={list.name}
          on={letOpen}
          onChange={setLetOpen}
        />
        {error ? (
          <p className={sheetStyles.error} role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Sheet>
  );
}

/** Make the change with the numbers it was shown with. */
function savePurpose(
  list: PipelineView,
  purpose: Purpose,
  preview: PurposePreview,
  {
    command,
    places = {},
    letOpen = true,
  }: {
    command: string;
    places?: Record<string, string>;
    letOpen?: boolean;
  },
): Promise<PipelinesView> {
  const held = heldStages(preview.stages_to_map);
  const let_in = letOpen
    ? preview.owners_without_access.map((owner) => owner.person_id)
    : [];
  return changePipeline(list.key, {
    commandId: command,
    purpose,
    confirmPeople: preview.people,
    confirmAmount: preview.amount,
    ...(let_in.length
      ? { people: [...new Set([...(list.people ?? []), ...let_in])] }
      : {}),
    ...(preview.new_stages || held.length
      ? {
          places: Object.fromEntries(
            held.map((row) => [row.key, places[row.key] ?? row.to]),
          ),
        }
      : {}),
  });
}

export function ListPurpose({
  list,
  team,
  onSaved,
}: {
  list: PipelineView;
  team: readonly Person[] | null;
  /** `stages`: its stages changed with it. */
  onSaved: (next: PipelinesView, stages: boolean) => void;
}) {
  const purpose = purposeOf(list.purpose);
  const outside = !isSales(purpose);
  const [asking, setAsking] = useState<Purpose | null>(null);
  const [sheet, setSheet] = useState<{
    round: number;
    open: boolean;
    purpose: Purpose;
    preview: PurposePreview;
  } | null>(null);
  const standard = PURPOSES.find((item) => item.key === purpose)!.word;
  const [word, setWord] = useState(list.word ?? standard);
  const [wordOf, setWordOf] = useState(list.word ?? standard);
  if (wordOf !== (list.word ?? standard)) {
    setWordOf(list.word ?? standard);
    setWord(list.word ?? standard);
  }
  // Shown at once; the answer puts it right.
  const [picked, setPicked] = useState<readonly string[] | null>(null);
  const people = new Set(picked ?? list.people ?? []);

  const failed = (reason: unknown) =>
    notify({
      id: "list-purpose",
      tone: "error",
      title: "Not saved",
      message: failWords(reason, "Check your connection and try again."),
    });
  const saved = (next: PipelinesView, stages: boolean) => {
    forgetPipelines();
    if (next.job) tellJob(next.job);
    onSaved(next, stages);
  };

  const pick = async (next: Purpose) => {
    setAsking(next);
    try {
      const preview = await previewPurpose(list.key, { purpose: next });
      const quiet =
        !preview.people &&
        !preview.won &&
        !preview.owners_without_access.length &&
        !heldStages(preview.stages_to_map).length;
      if (quiet)
        saved(
          await savePurpose(list, next, preview, { command: commandId() }),
          true,
        );
      else
        setSheet((now) => ({
          round: (now?.round ?? 0) + 1,
          open: true,
          purpose: next,
          preview,
        }));
    } catch (reason) {
      failed(reason);
    } finally {
      setAsking(null);
    }
  };

  const keepWord = () => {
    const next = word.trim().replace(/\s+/g, " ") || standard;
    setWord(next);
    if (next === (list.word ?? standard)) return;
    changePipeline(list.key, { word: next }).then(
      (view) => saved(view, false),
      (reason: unknown) => {
        setWord(list.word ?? standard);
        failed(reason);
      },
    );
  };

  const toggle = (personId: string) => {
    const next = new Set(people);
    if (!next.delete(personId)) next.add(personId);
    setPicked([...next]);
    changePipeline(list.key, { people: [...next] }).then(
      (view) => {
        saved(view, false);
        setPicked(null);
      },
      (reason: unknown) => {
        setPicked(null);
        failed(reason);
      },
    );
  };

  return (
    <section className={styles.card} aria-label={`About ${list.name}`}>
      <div className={styles.part}>
        <span className={sheetStyles.label}>What is this list for?</span>
        <PurposeChips
          value={asking ?? purpose}
          disabled={asking !== null}
          onPick={(next) => void pick(next)}
        />
      </div>
      {outside ? (
        <>
          <label className={`${styles.part} ${styles.word}`}>
            <span className={sheetStyles.label}>One of them is a</span>
            <input
              data-sx-feature="org_list_word"
              value={word}
              maxLength={WORD_MOST}
              autoCapitalize="none"
              onChange={(event) => setWord(event.target.value)}
              onBlur={keepWord}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
            />
          </label>
          <PeoplePick team={team} people={people} onToggle={toggle} />
        </>
      ) : null}
      {sheet ? (
        <PurposeSheet
          key={sheet.round}
          open={sheet.open}
          list={list}
          purpose={sheet.purpose}
          first={sheet.preview}
          onClose={() => setSheet((now) => now && { ...now, open: false })}
          onSaved={(next) => {
            setSheet((now) => now && { ...now, open: false });
            saved(next, true);
          }}
        />
      ) : null}
    </section>
  );
}

/** A new list: its name and what it is for; the rest is filled in. */
export function NewList({
  view,
  onMade,
}: {
  view: PipelinesView;
  onMade: (next: PipelinesView, key: string) => void;
}) {
  const [sheet, setSheet] = useState({ open: false, round: 0 });
  return (
    <>
      <button
        type="button"
        className={styles.newList}
        aria-haspopup="dialog"
        data-sx-feature="org_list_new_open"
        onClick={() =>
          setSheet((now) => ({ open: true, round: now.round + 1 }))
        }
      >
        <Plus size={18} aria-hidden="true" />
        New list
      </button>
      {sheet.round ? (
        <NewListSheet
          key={sheet.round}
          open={sheet.open}
          view={view}
          onClose={() => setSheet((now) => ({ ...now, open: false }))}
          onMade={(next, key) => {
            setSheet((now) => ({ ...now, open: false }));
            onMade(next, key);
          }}
        />
      ) : null}
    </>
  );
}

function NewListSheet({
  open,
  view,
  onClose,
  onMade,
}: {
  open: boolean;
  view: PipelinesView;
  onClose: () => void;
  onMade: (next: PipelinesView, key: string) => void;
}) {
  const [name, setName] = useState("");
  const [purpose, setPurpose] = useState<Purpose>("sales");
  // The purpose's own word, until another is written.
  const [word, setWord] = useState<string | null>(null);
  const [people, setPeople] = useState<ReadonlySet<string>>(new Set());
  const [sources, setSources] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const outside = !isSales(purpose);
  const team = useTeam(open && outside);
  const standard = PURPOSES.find((item) => item.key === purpose)!;
  const flip = (set: ReadonlySet<string>, key: string) => {
    const next = new Set(set);
    if (!next.delete(key)) next.add(key);
    return next;
  };
  const make = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await createPipeline({
        name: name.trim(),
        sources: [...sources],
        ...(outside
          ? {
              purpose,
              word: (word ?? standard.word).trim() || standard.word,
              people: [...people],
            }
          : { template: "simple" }),
      });
      const before = new Set(view.pipelines.map((item) => item.key));
      const made =
        next.pipelines.find((item) => !before.has(item.key)) ??
        next.pipelines[next.pipelines.length - 1];
      forgetPipelines();
      onMade(next, made.key);
    } catch (reason) {
      setError(failWords(reason, "Check your connection and try again."));
      setBusy(false);
    }
  };
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="New list"
      wide="center"
      data-sx-feature="org_list_new_sheet"
      footer={
        <span className={sheetStyles.actions}>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="primary"
            data-sx-feature="org_list_new_make"
            disabled={!name.trim() || busy}
            onClick={() => void make()}
          >
            {busy ? "Making…" : "Make list"}
          </Button>
        </span>
      }
    >
      <form
        className={sheetStyles.sheet}
        onSubmit={(event) => {
          event.preventDefault();
          void make();
        }}
      >
        <Field label="Name">
          <input
            value={name}
            maxLength={40}
            autoCapitalize="words"
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <div className={styles.part}>
          <span className={sheetStyles.label}>What is this list for?</span>
          <PurposeChips
            value={purpose}
            onPick={(next) => {
              setPurpose(next);
              if (!name.trim() && !isSales(next) && next !== "other")
                setName(PURPOSES.find((item) => item.key === next)!.name);
            }}
          />
          <p className={styles.always}>{standard.about}</p>
        </div>
        {outside ? (
          <>
            <Field label="One of them is a">
              <input
                value={word ?? standard.word}
                maxLength={WORD_MOST}
                autoCapitalize="none"
                onChange={(event) => setWord(event.target.value)}
              />
            </Field>
            <PeoplePick
              team={team}
              people={people}
              onToggle={(id) => setPeople((now) => flip(now, id))}
            />
          </>
        ) : null}
        {Object.keys(view.sources).length ? (
          <div className={styles.part} role="group" aria-label="New ones from">
            <span className={sheetStyles.label}>New ones from</span>
            <div className={sheetStyles.chips}>
              {Object.entries(view.sources).map(([key, words]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={sources.has(key)}
                  className={sheetStyles.chip}
                  onClick={() => setSources((now) => flip(now, key))}
                >
                  {words}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {error ? (
          <p className={sheetStyles.error} role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Sheet>
  );
}

/** Moves between lists that can still be undone: 48 hours each. */
export function RecentMoves({ onUndone }: { onUndone: () => void }) {
  const [jobs, setJobs] = useState<readonly BulkJob[]>([]);
  const [round, setRound] = useState(0);
  const [undoing, setUndoing] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    readBulkJobs(controller.signal).then(
      (answer) =>
        setJobs(
          (Array.isArray(answer?.jobs) ? answer.jobs : []).filter(
            (job) =>
              job.undoable &&
              (job.action === "list_move" || job.action === "list_purpose"),
          ),
        ),
      () => undefined,
    );
    return () => controller.abort();
  }, [round]);
  useEffect(() => {
    const again = () => {
      setRound((value) => value + 1);
      onUndone();
    };
    window.addEventListener(UNDONE_EVENT, again);
    return () => window.removeEventListener(UNDONE_EVENT, again);
  }, [onUndone]);
  if (!jobs.length) return null;
  return (
    <section className={styles.card} aria-label="Recent changes">
      <span className={sheetStyles.label}>Recent changes</span>
      <ul className={styles.moves}>
        {jobs.map((job) => (
          <li key={job.job_id}>
            <span>
              <strong>{job.words}</strong>
              <small>{ago(job.at)}</small>
            </span>
            <Button
              data-sx-feature="org_list_undo"
              disabled={undoing !== null}
              onClick={() => {
                setUndoing(job.job_id);
                forgetPipelines();
                void undoJob(job).finally(() => setUndoing(null));
              }}
            >
              {undoing === job.job_id ? "Undoing…" : "Undo"}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
