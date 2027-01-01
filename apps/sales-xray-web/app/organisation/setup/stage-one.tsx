"use client";

/**
 * One stage, opened from the road: its name to change in place, who stands
 * there, what it means, what the team gives on the way in, what each ad
 * platform hears, and how it looks to sellers. Changes wait for Save.
 */
import { ArrowDown, ArrowUp, Megaphone, Pencil, Trash2 } from "lucide-react";
import { useState, type CSSProperties } from "react";

import { AppLogo } from "../../leads/app-card";
import {
  STAGE_COLORS,
  problem,
  type Draft,
  type ProviderView,
  type StageView,
} from "../../leads/journey/journey-client";
import { StageGlyph } from "../../leads/journey/stage-glyph";
import {
  COLOR_WORDS,
  colorTone,
  stageTone,
} from "../../leads/journey/stage-look";
import { Door, Part, Toggle } from "../../settings/family";
import { controlChoiceValue } from "../../ui/kit";
import {
  LIST_WORDS,
  MEANINGS,
  meaningBlock,
  meaningOf,
  meaningWord,
  neighbours,
  removeBlock,
  stepped,
  withMeaning,
  type Meaning,
} from "./stage-editor-model";
import { peopleWords } from "./stage-road";
import styles from "./stage-editor.module.css";

/** What each kind of stage says about a lead. */
const SAYS: Record<Meaning, string> = {
  untouched: "Nobody has spoken to them yet",
  not_reached: "Your call was not answered",
  in_talks: "You spoke to them",
  interested: "They want it",
  meeting: "A meeting or visit is booked",
  won: "They bought",
  lost: "They won't buy",
  junk: "Not a real lead",
};

/** The same in a list that does not sell. */
const LIST_SAYS: Partial<Record<Meaning, string>> = {
  lost: "Nothing more to do with them",
};

/** What the team is asked for on the way in (journey/transitions.py). */
const GIVES: Record<string, string> = {
  next_action: "When to follow up",
  meeting: "The meeting's date, time and type",
  reason: "Why",
  nc_reason: "Why the call didn't connect",
  amount: "What the deal is worth",
};

/** What a platform hears when somebody reaches this stage, or null. */
export function hears(provider: ProviderView, key?: string): string | null {
  const match = provider.matches.find((item) => item.stageKey === key);
  if (!match) return null;
  const name = match.state === "new" ? match.suggested : match.saved;
  return name ? (match.words ?? `“${name}”`) : null;
}

export function meaningWords(stage: Draft, saved?: StageView): string {
  return saved &&
    saved.kind === stage.kind &&
    saved.milestone === stage.milestone &&
    saved.milestone !== "other" &&
    saved.meaning
    ? saved.meaning
    : SAYS[meaningOf(stage)];
}

export function StageOne({
  stage,
  saved,
  list,
  first,
  canEdit,
  busy,
  peopleHref,
  ads,
  sells = true,
  onAds,
  onChange,
  onRemove,
}: {
  stage: Draft;
  /** The stage as the server has it; a new one has none yet. */
  saved?: StageView;
  list: Draft[];
  first: boolean;
  canEdit: boolean;
  busy: boolean;
  /** These people in Leads; none for a stage that is not saved yet. */
  peopleHref: string | null;
  /** The platforms that are sent stages; null: not this list, or not read. */
  ads: ProviderView[] | null;
  /** False: in a list for people the company does not sell to. */
  sells?: boolean;
  onAds: () => void;
  onChange: (next: Draft[]) => void;
  onRemove: () => void;
}) {
  // As typed: a name the list can't have stays here, with the reason.
  const [typed, setTyped] = useState(stage.label);
  const [opened] = useState(stage.label);
  const [cold, setCold] = useState(stage.coldLabel ?? "");
  const patch = (change: Partial<Draft>) =>
    list.map((each) => (each.id === stage.id ? { ...each, ...change } : each));
  const wrong =
    typed.trim() === stage.label
      ? null
      : problem(patch({ label: typed.trim() }), sells);
  const meaning = meaningOf(stage);
  const locked = stage.kind === "new" || stage.kind === "not_connected";
  const allowed = locked
    ? []
    : MEANINGS.filter(
        (item) =>
          (sells || item.key in LIST_WORDS) &&
          !meaningBlock(list, stage, item.key),
      );
  const same =
    saved?.kind === stage.kind && saved?.milestone === stage.milestone;
  const gives = same
    ? (saved?.mustGive ?? []).map((need) => GIVES[need]).filter(Boolean)
    : [];
  const blocked = removeBlock(list, stage);
  const { before, after } = neighbours(list, stage);
  const move = (by: -1 | 1) => {
    const next = stepped(list, stage, by);
    return next === list ? null : next;
  };
  const sooner = first ? null : move(-1);
  const later = first ? null : move(1);

  return (
    <div className={styles.one}>
      <div className={styles.top}>
        <StageGlyph
          kind={stage.kind}
          milestone={stage.milestone}
          color={stageTone(stage)}
          size={44}
        />
        <div>
          {canEdit ? (
            <label className={styles.rename}>
              {/* The same words, unseen: a long name takes a second line. */}
              <span aria-hidden="true">{typed || " "}</span>
              <textarea
                data-sx-feature="org_setup_stage_editor_stage_name"
                aria-label="Stage name"
                aria-invalid={!!wrong}
                aria-describedby={wrong ? "stage-name-wrong" : undefined}
                autoComplete="off"
                enterKeyHint="done"
                maxLength={40}
                rows={1}
                disabled={busy}
                value={typed}
                onChange={(event) => {
                  const next = event.target.value.replace(/\s*\n\s*/g, " ");
                  setTyped(next);
                  // Refused: its own name again, never the letters before.
                  const label = [next.trim(), saved?.label, opened].find(
                    (name) => name && !problem(patch({ label: name }), sells),
                  );
                  if (label && label !== stage.label)
                    onChange(patch({ label }));
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  event.currentTarget.blur();
                }}
              />
              <Pencil aria-hidden="true" />
            </label>
          ) : (
            <h3>{stage.label}</h3>
          )}
          {wrong ? (
            <p id="stage-name-wrong" role="status" data-wrong="">
              {wrong}
            </p>
          ) : (
            <p>
              {(sells ? null : LIST_SAYS[meaning]) ??
                meaningWords(stage, saved)}
            </p>
          )}
        </div>
      </div>

      {canEdit && peopleHref && stage.leads > 0 ? (
        <Part>
          <Door
            feature="org_stages_people_open"
            href={peopleHref}
            name={`${peopleWords(stage.leads)} here now`}
            said="Open their leads"
          />
        </Part>
      ) : null}

      {gives.length || ads?.length ? (
        <Part>
          {gives.length ? (
            <div className={styles.fact}>
              <small>The team fills in</small>
              <b>{gives.join(", ")}</b>
            </div>
          ) : null}
          {ads?.map((provider) => {
            const name = hears(provider, stage.key);
            // Nothing goes under a name nobody agreed to yet.
            const waits =
              !!name &&
              provider.matches.some(
                (item) => item.stageKey === stage.key && item.state === "new",
              );
            return (
              <div key={provider.id} className={styles.fact} data-logo="">
                <AppLogo brands={[provider.brand]} size={32} />
                <span>
                  <small>
                    {waits
                      ? `${provider.name} will hear, once you agree`
                      : `${provider.name} hears`}
                  </small>
                  <b data-none={name ? undefined : ""}>{name ?? "Nothing"}</b>
                </span>
              </div>
            );
          })}
        </Part>
      ) : null}
      {canEdit && ads && !ads.length ? (
        <Part>
          <Door
            feature="org_setup_stages_ad_platforms"
            icon={Megaphone}
            name="Tell your ads"
            said="They find more people like these"
            onClick={onAds}
          />
        </Part>
      ) : null}

      {canEdit && allowed.length > 1 ? (
        <Part title="What it means" flat>
          <div className={styles.means}>
            {allowed.map((item) => (
              <button
                data-sx-feature="org_stage_editor_kind_select"
                data-sx-kind="change"
                data-sx-value={controlChoiceValue(
                  [
                    "new",
                    "not_connected",
                    "follow_up",
                    "interested",
                    "won",
                    "lost",
                    "junk",
                  ],
                  item.key,
                )}
                key={item.key}
                type="button"
                aria-pressed={meaning === item.key}
                disabled={busy}
                onClick={() => {
                  if (meaning !== item.key)
                    onChange(
                      list.map((each) =>
                        each.id === stage.id
                          ? withMeaning(each, item.key)
                          : each,
                      ),
                    );
                }}
              >
                <StageGlyph
                  kind={item.kind}
                  milestone={item.milestone}
                  size={26}
                />
                {meaningWord(item.key, sells)}
              </button>
            ))}
          </div>
          {stage.leads > 0 ? (
            <p className={styles.help}>
              More to choose from once nobody stands here.
            </p>
          ) : null}
        </Part>
      ) : null}

      {canEdit ? (
        <>
          <Part>
            {first && !sells ? null : first ? (
              <label className={styles.cold}>
                <span>Name on cold leads</span>
                <input
                  data-sx-feature="org_setup_stage_editor_cold"
                  autoComplete="off"
                  enterKeyHint="done"
                  maxLength={40}
                  placeholder={stage.label}
                  disabled={busy}
                  value={cold}
                  onChange={(event) => {
                    // As it is typed: Back closing the sheet keeps it.
                    setCold(event.target.value);
                    const next = event.target.value.trim() || null;
                    if (next !== (stage.coldLabel ?? null))
                      onChange(patch({ coldLabel: next }));
                  }}
                />
              </label>
            ) : (
              <>
                {before ? (
                  <div className={styles.place}>
                    <span>
                      <small>After</small>
                      <b>{before.label}</b>
                    </span>
                    {sooner ? (
                      <button
                        data-sx-feature="org_setup_stage_editor_move_up"
                        type="button"
                        disabled={busy}
                        aria-label={`Put it before ${before.label}`}
                        onClick={() => onChange(sooner)}
                      >
                        <ArrowDown aria-hidden="true" />
                        Sooner
                      </button>
                    ) : null}
                  </div>
                ) : null}
                {after ? (
                  <div className={styles.place}>
                    <span>
                      <small>Before</small>
                      <b>{after.label}</b>
                    </span>
                    {later ? (
                      <button
                        data-sx-feature="org_setup_stage_editor_move_down"
                        type="button"
                        disabled={busy}
                        aria-label={`Put it after ${after.label}`}
                        onClick={() => onChange(later)}
                      >
                        <ArrowUp aria-hidden="true" />
                        Later
                      </button>
                    ) : null}
                  </div>
                ) : null}
                <Toggle
                  feature="org_setup_stage_editor_edit"
                  title="Sellers see it"
                  on={stage.visible !== false}
                  disabled={busy}
                  onChange={(visible) => onChange(patch({ visible }))}
                />
              </>
            )}
          </Part>

          <Part title="Its colour" flat>
            <div className={styles.colours} role="group" aria-label="Colour">
              <button
                data-sx-feature="org_setup_stage_editor_auto"
                type="button"
                aria-pressed={!stage.color}
                disabled={busy}
                onClick={() => {
                  if (stage.color) onChange(patch({ color: null }));
                }}
              >
                Auto
              </button>
              {STAGE_COLORS.map((color) => (
                <button
                  data-sx-feature="org_setup_stage_editor_swatch"
                  key={color}
                  type="button"
                  aria-label={COLOR_WORDS[color]}
                  aria-pressed={stage.color === color}
                  disabled={busy}
                  style={{ "--stage": colorTone(color) } as CSSProperties}
                  onClick={() => {
                    if (stage.color !== color) onChange(patch({ color }));
                  }}
                >
                  <StageGlyph
                    kind={stage.kind}
                    milestone={stage.milestone}
                    color="var(--stage)"
                    size={36}
                  />
                </button>
              ))}
            </div>
          </Part>

          {blocked ? (
            <p className={styles.help}>{blocked}</p>
          ) : (
            <button
              data-sx-feature="org_setup_stage_editor_remove_stage"
              type="button"
              className={styles.danger}
              disabled={busy}
              onClick={onRemove}
            >
              <Trash2 aria-hidden="true" />
              Remove this stage
            </button>
          )}
        </>
      ) : null}
    </div>
  );
}
