"use client";
import {
  Check,
  ChevronDown,
  Phone,
  Plus,
  Smartphone,
  Sparkles,
  X,
} from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { notify } from "../../notice-center";
import { keepDraft, readDraft } from "../../leads/drafts";
import { LeadsError } from "../../leads/leads-client";
import { OVERLAY_DEPTH_KEY, OVERLAY_FORWARD_EVENT } from "../../ui/back-close";
import { controlChoiceValue } from "../../ui/kit";
import { Sheet } from "../../ui/sheet";
import { useWorkspaceAccess } from "../../workspace-access";
import {
  MAIN_PIPELINE,
  applyTemplate,
  drafts,
  inPipeline,
  previewTemplate,
  problem,
  readJourney,
  saveStages,
  type Draft,
  type JourneyView,
  type ProviderView,
  type TemplateView,
} from "../../leads/journey/journey-client";
import {
  stageName,
  stageTone,
  type Side,
} from "../../leads/journey/stage-look";
import { StageGlyph } from "../../leads/journey/stage-glyph";
import { Family, Go, Say, Soft } from "../../settings/family";
import { useDesk } from "../../ui/desk";
import {
  MAX_STAGES,
  MEANINGS,
  addStage,
  destinations,
  live,
  LIST_WORDS,
  meaningWord,
  meaningOf,
  readyLeft,
  recommendedMap,
  removeBlock,
  removed,
  road,
  stands,
  type Meaning,
} from "./stage-editor-model";
import { StageOne } from "./stage-one";
import { StageRoad, inWords, peopleWords } from "./stage-road";
import styles from "./stage-editor.module.css";

// What a stage of your own may count as (the first stage and Not Connected are one each).
const ADDABLE: Meaning[] = [
  "in_talks",
  "interested",
  "meeting",
  "won",
  "lost",
  "junk",
];

const tone = (value: string) => ({ "--stage": value }) as CSSProperties;
const same = (a: string, b: string) =>
  a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

type Open =
  | { kind: "more"; id: string }
  | { kind: "move"; id: string }
  | { kind: "add" }
  | { kind: "custom" }
  | { kind: "recommend" }
  | null;

/**
 * The open sheet in the address: ?stage=<stage id> for that stage's More,
 * ?add=stage for a stage of your own (a stage's id can be "new").
 */
type SheetAddress = ["stage", string] | ["add", "stage"];

function sheetInAddress(): Open {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location.search);
  if (params.get("add") === "stage") return { kind: "custom" };
  const id = params.get("stage");
  return id ? { kind: "more", id } : null;
}

/** Whether the current history entry is an open sheet's own (back-close). */
function onSheetEntry(): boolean {
  const state: unknown = window.history.state;
  const depth =
    state && typeof state === "object"
      ? (state as Record<string, unknown>)[OVERLAY_DEPTH_KEY]
      : 0;
  return typeof depth === "number" && depth > 0;
}

function writeSheetAddress(sheet: SheetAddress | null) {
  const before = new URLSearchParams(window.location.search);
  const next = new URLSearchParams(before);
  next.delete("stage");
  if (next.get("add") === "stage") next.delete("add");
  if (sheet) next.set(sheet[0], sheet[1]);
  const query = next.toString();
  if (query === before.toString()) return;
  window.history.replaceState(
    window.history.state,
    "",
    `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
  );
}

/** Unsaved changes kept on this device, only for the list they were made on. */
function keptDraft(key: string, version: number, ids: string): Draft[] | null {
  try {
    const kept = JSON.parse(readDraft(key) || "null") as {
      version?: number;
      ids?: string;
      list?: unknown;
    } | null;
    return kept?.version === version &&
      kept.ids === ids &&
      Array.isArray(kept.list)
      ? (kept.list as Draft[])
      : null;
  } catch {
    return null;
  }
}

/**
 * Lead stages as one road (26 Dec 2026): a new lead at the foot, a customer on
 * top, and the people who stand at each stage. One tap opens a stage. Changes
 * wait until Save, with Undo in the corner after it (owner, production reports
 * 151 and 133, 3 Nov 2026: a swipe moved and saved real stages).
 */
export function StageEditor({
  view,
  pipeline,
  templates,
  ads,
  onAds,
  onSaved,
  sells = true,
  word = "contact",
}: {
  view: JourneyView;
  pipeline: string;
  /** False: a list for people the company does not sell to. */
  sells?: boolean;
  /** One of its people, in the list's own word. */
  word?: string;
  templates: TemplateView[] | null;
  /** The platforms that are sent stages; null: not this list, or not read yet. */
  ads: ProviderView[] | null;
  onAds: () => void;
  onSaved: (next: JourneyView) => void;
}) {
  const desk = useDesk();
  const saved = useMemo(() => drafts(view), [view]);
  const tenant = useWorkspaceAccess()?.context?.tenantId ?? "";
  const draftKey = `stages:${tenant}:${pipeline}`;
  const savedIds = saved.map((stage) => stage.id).join(" ");
  // Changes not saved yet: nothing reaches the server before Save. They stay on
  // this device until Save or Discard, so Back, Forward or a refresh never lose
  // them (QA robot, 8 Nov 2026: a Cold name typed in More was gone after each).
  const [draft, setDraft] = useState<Draft[] | null>(() =>
    keptDraft(draftKey, view.version, savedIds),
  );
  useEffect(() => {
    keepDraft(
      draftKey,
      draft
        ? JSON.stringify({ version: view.version, ids: savedIds, list: draft })
        : "",
    );
  }, [draft, draftKey, savedIds, view.version]);
  // The list as the owner last left it, until the server has every change.
  const [pending, setPending] = useState<Draft[] | null>(null);
  const list = draft ?? pending ?? saved;
  const order = live(list);
  const canEdit = view.canEdit;
  const [side, setSide] = useState<Side>("inbound");
  const [open, setOpen] = useState<Open>(() => {
    const asked = sheetInAddress();
    return canEdit || asked?.kind === "more" ? asked : null;
  });
  // A stage of your own: its name is kept as typed, like the list.
  const customKey = `${draftKey}:new`;
  const [custom, setCustomNow] = useState<{ label: string; meaning: Meaning }>(
    () => ({
      label: readDraft(customKey),
      meaning: sells ? "interested" : "in_talks",
    }),
  );
  const setCustom = (next: { label: string; meaning: Meaning }) => {
    setCustomNow(next);
    keepDraft(customKey, next.label);
  };
  const [busy, setBusy] = useState(false);
  const version = useRef(view.version);
  const stages = useRef(view.stages);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const ticket = useRef(0);
  useEffect(() => {
    version.current = view.version;
    stages.current = view.stages;
  }, [view]);

  const recommended = templates?.find((item) => item.id === "recommended");
  // Use recommended's preview: today's stages and where their leads go.
  const [moves, setMoves] = useState<
    { from: string; leads: number; to: string }[] | null
  >(null);
  const differs =
    !!recommended &&
    (recommended.stages.length !== order.length ||
      recommended.stages.some(
        (item, index) => !same(item.label, order[index]?.label ?? ""),
      ));
  const sheetStage =
    open && "id" in open
      ? list.find((stage) => stage.id === open.id)
      : undefined;

  // The open sheet is in the address, as Leads keeps ?lead=<id> (orchestrator,
  // 8 Nov 2026): on the sheet's own Back entry, so Back closes it, and Forward
  // or a refresh opens it again.
  const address: SheetAddress | null =
    open?.kind === "custom"
      ? ["add", "stage"]
      : open?.kind === "more" && sheetStage
        ? ["stage", open.id]
        : null;
  const [addressName, addressValue] = address ?? [null, null];
  useEffect(() => {
    const sheet =
      addressName === "add"
        ? (["add", "stage"] as SheetAddress)
        : addressName === "stage" && addressValue
          ? (["stage", addressValue] as SheetAddress)
          : null;
    // Beside the road on a computer nothing opens over the page: the address
    // says it at once.
    if (desk && addressName !== "add") {
      if (!onSheetEntry()) writeSheetAddress(sheet);
      return;
    }
    if (!sheet) {
      // A refresh with a sheet open left it on the page's own entry.
      if (!onSheetEntry()) writeSheetAddress(null);
      return;
    }
    // Only on the sheet's own entry, never the page's: Back must land clean.
    let timer = 0;
    let tries = 0;
    const write = () => {
      if (onSheetEntry()) writeSheetAddress(sheet);
      else if (++tries < 30) timer = window.setTimeout(write, 100);
    };
    timer = window.setTimeout(write, 0);
    return () => window.clearTimeout(timer);
  }, [addressName, addressValue, desk]);
  useEffect(() => {
    const claim = (event: Event) => {
      const again = sheetInAddress();
      if (!again || (!canEdit && again.kind !== "more")) return;
      event.preventDefault();
      setOpen(again);
    };
    window.addEventListener(OVERLAY_FORWARD_EVENT, claim);
    return () => window.removeEventListener(OVERLAY_FORWARD_EVENT, claim);
  }, [canEdit]);

  /** Saves the whole list now, one save after another, then offers Undo. */
  function commit(
    next: Draft[],
    title: string,
    options: {
      undo?: Draft[];
      map?: Record<string, string>;
      message?: string;
      /** The changes that wait again when this isn't saved. */
      keep?: Draft[] | null;
    } = {},
  ) {
    const issue = problem(next, sells);
    if (issue) {
      notify({ id: "org-stage", tone: "error", title: issue });
      return;
    }
    const mine = ++ticket.current;
    setDraft(null);
    setPending(next);
    const done = (fresh: JourneyView) => {
      version.current = fresh.version;
      stages.current = fresh.stages;
      if (mine === ticket.current) setPending(null);
      onSaved(fresh);
      const undo = options.undo;
      notify({
        id: "org-stage",
        tone: "success",
        title,
        ...(options.message ? { message: options.message } : {}),
        ...(undo
          ? { action: { label: "Undo", run: () => commit(undo, "Undone") } }
          : {}),
      });
    };
    queue.current = queue.current.then(async () => {
      try {
        done(await saveStages(version.current, next, pipeline, options.map));
      } catch (reason) {
        // Somebody else saved the list meanwhile: a change made on the old one
        // can never be saved, so the newest one shows, ready to change.
        const fresh =
          reason instanceof LeadsError && reason.status === 422
            ? await readJourney(pipeline).catch(() => null)
            : null;
        const newer = !!fresh && fresh.version !== version.current;
        // Saved the first time, and only the answer was lost.
        if (newer && stands(drafts(fresh), next)) return done(fresh);
        if (mine === ticket.current) {
          setPending(null);
          // No net, or the server said no: the changes stay, ready to save.
          if (!newer && options.keep) setDraft(options.keep);
        }
        if (fresh && newer) {
          version.current = fresh.version;
          stages.current = fresh.stages;
          onSaved(fresh);
        }
        notify({
          id: "org-stage",
          tone: "error",
          title: "Not saved",
          message: newer
            ? "Someone else changed the stages just now. You see the newest: make your change again."
            : reason instanceof LeadsError
              ? reason.message
              : "Check your connection and press Save again.",
        });
      }
    });
  }

  /** Keeps a change on screen until Save; a list that can't be saved says why now. */
  function edit(next: Draft[]) {
    // One save at a time: a stage just added has no key until it comes back.
    if (pending) return;
    const issue = problem(next, sells);
    if (issue) {
      notify({ id: "org-stage", tone: "error", title: issue });
      return;
    }
    // All put back as it was: nothing waits for Save.
    setDraft(JSON.stringify(next) === JSON.stringify(saved) ? null : next);
  }

  const save = () => {
    if (!draft) return;
    setOpen(null);
    commit(draft, "Stages saved", { undo: saved, keep: draft });
  };

  function remove(stage: Draft) {
    if (removeBlock(list, stage)) {
      notify({
        id: "org-stage",
        tone: "info",
        title: removeBlock(list, stage) ?? "",
      });
      return;
    }
    if (stage.leads > 0) {
      setOpen({ kind: "move", id: stage.id });
      return;
    }
    setOpen(null);
    // One that was never saved leaves nothing behind.
    edit(
      stage.key
        ? removed(list, stage.id)
        : list.filter((each) => each.id !== stage.id),
    );
  }

  // Moving a stage's leads is confirmed in its own sheet, so it saves there,
  // with any changes waiting beside it.
  function removeTo(stage: Draft, target: Draft) {
    setOpen(null);
    if (!stage.key || !target.key) return;
    commit(removed(list, stage.id), `Removed ${stage.label}`, {
      map: { [stage.key]: target.key },
      message: `${peopleWords(stage.leads)} moved to ${target.label}.`,
      keep: draft,
    });
  }

  function add(stage: { label: string; meaning: Meaning; milestone?: string }) {
    const meaning = MEANINGS.find((item) => item.key === stage.meaning)!;
    setOpen(null);
    setCustom({ label: "", meaning: sells ? "interested" : "in_talks" });
    edit(
      addStage(list, {
        label: stage.label,
        kind: meaning.kind,
        milestone: stage.milestone ?? meaning.milestone,
      }),
    );
  }

  // What moves where, before the switch (phone personas, 1 Nov 2026: Use
  // recommended switched with no preview of where the leads go).
  async function openRecommended() {
    setOpen({ kind: "recommend" });
    setMoves(null);
    try {
      await queue.current;
      const preview = await previewTemplate(
        version.current,
        "recommended",
        pipeline,
      );
      const map = recommendedMap(stages.current, preview);
      setMoves(
        preview.landings
          .filter((landing) => landing.leads > 0)
          .map((landing) => ({
            from: landing.fromLabel,
            leads: landing.leads,
            to:
              preview.stages.find(
                (stage) =>
                  stage.key === (map[landing.fromKey] ?? landing.toKey),
              )?.label ?? landing.toLabel,
          })),
      );
    } catch {
      setMoves([]);
    }
  }

  async function adoptRecommended() {
    setBusy(true);
    try {
      await queue.current;
      const preview = await previewTemplate(
        version.current,
        "recommended",
        pipeline,
      );
      const fresh = await applyTemplate(
        version.current,
        "recommended",
        pipeline,
        recommendedMap(stages.current, preview),
      );
      version.current = fresh.version;
      stages.current = fresh.stages;
      setDraft(null);
      setPending(null);
      onSaved(fresh);
      setOpen(null);
      notify({ id: "org-stage", tone: "success", title: "Stages updated" });
    } catch (reason) {
      notify({
        id: "org-stage",
        tone: "error",
        title: "Not changed",
        message: reason instanceof Error ? reason.message : "Try again.",
      });
    } finally {
      setBusy(false);
    }
  }

  const customTaken = order.some((stage) => same(stage.label, custom.label));
  const hasJunk = order.some((stage) => stage.kind === "junk");

  const saving = pending !== null;
  const steps = road(list);
  const won = steps
    .filter((stage) => stage.kind === "won")
    .reduce((sum, stage) => sum + stage.leads, 0);
  const walking = steps.reduce((sum, stage) => sum + stage.leads, 0) - won;
  const place = pipeline === MAIN_PIPELINE ? "" : inPipeline(pipeline).slice(1);
  const one = sheetStage ? (
    <StageOne
      // Its own typed name goes with it.
      key={sheetStage.id}
      stage={sheetStage}
      saved={view.stages.find((stage) => stage.key === sheetStage.key)}
      list={list}
      first={order[0]?.id === sheetStage.id}
      canEdit={canEdit}
      busy={saving}
      peopleHref={
        sheetStage.key
          ? `/leads?tab=all&stage=${encodeURIComponent(sheetStage.key)}&side=all${place ? `&${place}` : ""}`
          : null
      }
      ads={ads}
      sells={sells}
      onAds={onAds}
      onChange={edit}
      onRemove={() => remove(sheetStage)}
    />
  ) : null;
  const beside = desk && open?.kind === "more" && one;

  return (
    <Family className={styles.editor}>
      <section className={styles.main} aria-label="Stages">
        {canEdit ? (
          <Say
            sub={
              !sells
                ? "Not in your sales numbers"
                : won
                  ? `${inWords(won)} became ${won === 1 ? "a customer" : "customers"}`
                  : walking
                    ? "No customers yet"
                    : "New leads start at the bottom"
            }
            tone={won ? "good" : undefined}
          >
            {walking
              ? `${peopleWords(walking)} on the way`
              : "Nobody on the way"}
          </Say>
        ) : null}
        <StageRoad
          list={list}
          picked={beside ? sheetStage!.id : null}
          numbers={canEdit}
          movable={canEdit && !saving}
          onOpen={(stage) => setOpen({ kind: "more", id: stage.id })}
          onMoved={edit}
        />
        {canEdit ? (
          <div className={styles.under}>
            {order.length < MAX_STAGES ? (
              <Soft
                feature="org_stages_add_open"
                icon={<Plus aria-hidden="true" />}
                disabled={saving}
                // No ready ones for a list that does not sell: its own at once.
                onClick={() => setOpen({ kind: sells ? "add" : "custom" })}
              >
                Add a stage
              </Soft>
            ) : null}
            {differs ? (
              <button
                data-sx-feature="org_stages_recommended_open"
                type="button"
                className={styles.quiet}
                disabled={busy || saving}
                onClick={() => void openRecommended()}
              >
                <Sparkles aria-hidden="true" />
                Use recommended
              </button>
            ) : null}
          </div>
        ) : null}
        {draft ? (
          <div
            className={styles.saveBar}
            role="group"
            aria-label="Unsaved changes"
          >
            <button
              data-sx-feature="org_setup_stage_editor_discard"
              type="button"
              className={styles.discard}
              onClick={() => {
                setOpen(null);
                setDraft(null);
              }}
            >
              Discard
            </button>
            <Go feature="org_setup_stage_editor_save" onClick={save}>
              Save
            </Go>
          </div>
        ) : null}
      </section>

      <section
        className={styles.side}
        aria-label={beside ? sheetStage!.label : "Preview"}
      >
        {beside ? (
          <div className={styles.panel}>
            <button
              data-sx-feature="org_stages_panel_close"
              type="button"
              className={styles.close}
              aria-label="Close"
              onClick={() => setOpen(null)}
            >
              <X aria-hidden="true" />
            </button>
            {one}
          </div>
        ) : (
          <Preview
            list={list}
            side={side}
            onSide={setSide}
            sells={sells}
            word={word}
          />
        )}
      </section>

      <Sheet
        data-sx-feature="org_setup_stage_editor_sheet"
        open={!desk && open?.kind === "more" && !!sheetStage}
        onClose={() => setOpen(null)}
        title={sheetStage?.label ?? ""}
        hideTitle
        className={styles.oneSheet}
        footer={
          draft ? (
            <Go feature="org_setup_stage_editor_save" onClick={save}>
              Save
            </Go>
          ) : undefined
        }
      >
        {!desk && open?.kind === "more" ? one : null}
      </Sheet>

      <Sheet
        data-sx-feature="org_setup_stage_editor_sheet"
        open={open?.kind === "move" && !!sheetStage}
        onClose={() => setOpen(null)}
        title={
          sheetStage
            ? `Where do ${peopleWords(sheetStage.leads)} go?`
            : "Where do they go?"
        }
        wide="center"
      >
        {open?.kind === "move" && sheetStage ? (
          <div className={styles.rows}>
            {destinations(list, sheetStage)
              .filter((stage) => stage.key)
              .map((stage) => (
                <button
                  data-sx-feature="org_setup_stage_editor_remove_to"
                  key={stage.id}
                  type="button"
                  onClick={() => removeTo(sheetStage, stage)}
                >
                  <StageGlyph
                    kind={stage.kind}
                    milestone={stage.milestone ?? undefined}
                    color={stageTone(stage)}
                    size={32}
                  />
                  {stage.label}
                </button>
              ))}
          </div>
        ) : null}
      </Sheet>

      <Sheet
        data-sx-feature="org_setup_stage_editor_new_stage_sheet"
        open={open?.kind === "add"}
        onClose={() => setOpen(null)}
        title="Add a stage"
        wide="center"
      >
        {open?.kind === "add" ? (
          <div className={styles.rows}>
            {readyLeft(list).map((item) => (
              <button
                data-sx-feature="org_setup_stage_editor_add"
                key={item.label}
                type="button"
                onClick={() =>
                  add({
                    label: item.label,
                    meaning: meaningOf({
                      kind: "interested",
                      milestone: item.milestone,
                    }),
                    milestone: item.milestone,
                  })
                }
              >
                <StageGlyph
                  kind="interested"
                  milestone={item.milestone}
                  size={32}
                />
                {item.label}
              </button>
            ))}
            <button
              data-sx-feature="org_stages_custom_open"
              type="button"
              onClick={() => setOpen({ kind: "custom" })}
            >
              <span className={styles.plus}>
                <Plus aria-hidden="true" />
              </span>
              Your own
            </button>
          </div>
        ) : null}
      </Sheet>

      <Sheet
        data-sx-feature="org_setup_stage_editor_new_stage_sheet"
        open={open?.kind === "custom"}
        onClose={() => setOpen(null)}
        title="Your own stage"
        wide="center"
        footer={
          <Go
            feature="org_setup_stage_editor_add_stage"
            disabled={
              !custom.label.trim() ||
              customTaken ||
              (custom.meaning === "junk" && hasJunk)
            }
            onClick={() => add(custom)}
          >
            Add stage
          </Go>
        }
      >
        {open?.kind === "custom" ? (
          <div className={styles.one}>
            <input
              data-sx-feature="org_setup_stage_editor_new_stage_name"
              className={styles.field}
              aria-label="New stage name"
              placeholder="Name it"
              autoComplete="off"
              maxLength={40}
              autoFocus
              value={custom.label}
              onChange={(event) =>
                setCustom({ ...custom, label: event.target.value })
              }
            />
            {customTaken ? (
              <p className={styles.help} role="status">
                You have one with this name.
              </p>
            ) : null}
            <div
              className={styles.means}
              role="group"
              aria-label="What it means"
            >
              {ADDABLE.filter((key) =>
                sells ? key !== "junk" || !hasJunk : key in LIST_WORDS,
              ).map((key) => {
                const item = MEANINGS.find((each) => each.key === key)!;
                return (
                  <button
                    data-sx-feature="org_setup_stage_editor_custom"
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
                      key,
                    )}
                    key={key}
                    type="button"
                    aria-pressed={custom.meaning === key}
                    onClick={() => setCustom({ ...custom, meaning: key })}
                  >
                    <StageGlyph
                      kind={item.kind}
                      milestone={item.milestone}
                      size={26}
                    />
                    {meaningWord(key, sells)}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
      </Sheet>

      <Sheet
        data-sx-feature="org_setup_stage_editor_use_recommended_sheet"
        open={open?.kind === "recommend"}
        onClose={() => setOpen(null)}
        title="Use recommended"
        wide="center"
        footer={
          <Go
            feature="org_stages_recommended_apply"
            icon={<Check aria-hidden="true" />}
            busy={busy}
            onClick={() => void adoptRecommended()}
          >
            Use these stages
          </Go>
        }
      >
        {open?.kind === "recommend" ? (
          <div className={styles.one}>
            <ol className={styles.recommended}>
              {recommended?.stages.map((stage) => (
                <li key={stage.label}>
                  <StageGlyph
                    kind={stage.kind}
                    milestone={stage.milestone}
                    size={28}
                  />
                  {stage.label}
                </li>
              ))}
            </ol>
            {moves === null ? (
              <p className={styles.help}>Checking where your leads go…</p>
            ) : moves.length ? (
              <ul className={styles.moves} aria-label="What moves where">
                {moves.map((move) => (
                  <li key={move.from}>
                    {peopleWords(move.leads)} from {move.from} go to {move.to}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </Sheet>
    </Family>
  );
}

/** What a seller sees on Leads (Dipak's screen), drawn from the list as it is now. Folded
 *  on a phone so the stages come first (owner, 31 Oct 2026); one tap opens it: the side
 *  selector, the three work views, the stage picker and one lead row. */
function Preview({
  list,
  side,
  onSide,
  sells,
  word,
}: {
  list: Draft[];
  side: Side;
  onSide: (next: Side) => void;
  sells: boolean;
  /** One of its people, for a list that does not sell. */
  word: string;
}) {
  // Open from the start where it sits beside the list (a computer).
  const [open, setOpen] = useState(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(min-width: 900px)").matches,
  );
  const shown = live(list).filter((stage) => stage.visible !== false);
  const first = shown[0];
  return (
    <div className={styles.previewBox}>
      <button
        data-sx-feature="org_setup_stage_editor_preview_what_sellers_see"
        type="button"
        className={styles.previewToggle}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Smartphone size={18} aria-hidden="true" />
        <span>What sellers see</span>
        <ChevronDown
          size={18}
          aria-hidden="true"
          className={styles.previewChevron}
          data-open={open || undefined}
        />
      </button>
      {open ? (
        <div
          className={styles.phone}
          data-side={side}
          role="group"
          aria-label={
            sells
              ? `What sellers see on ${side === "inbound" ? "Inbound" : "Cold"} Leads`
              : `What they see for a ${word}`
          }
        >
          {sells ? (
            <div
              className={styles.selector}
              role="group"
              aria-label="Preview side"
            >
              <button
                data-sx-feature="org_setup_stage_editor_inbound_leads"
                type="button"
                aria-pressed={side === "inbound"}
                onClick={() => onSide("inbound")}
              >
                Inbound
              </button>
              <button
                data-sx-feature="org_setup_stage_editor_cold_leads"
                type="button"
                aria-pressed={side === "cold"}
                onClick={() => onSide("cold")}
              >
                Cold
              </button>
            </div>
          ) : null}
          <div className={styles.views} aria-hidden="true">
            <span data-on="">{sells ? "To Call" : "To contact today"}</span>
            <span>Follow-ups</span>
            <span>{sells ? "All Leads" : "All"}</span>
          </div>
          <div className={styles.dropHead} aria-hidden="true">
            <span>All stages</span>
            <ChevronDown size={14} />
          </div>
          {/* A sample row as Dipak's mockup draws one (orchestrator, 31 Oct 2026): a
              made-up person in the first stage sellers see. */}
          <div className={styles.leadRow} aria-hidden="true">
            <span className={styles.avatar}>NK</span>
            <span className={styles.leadLines}>
              <strong>Neha Kapoor</strong>
              {first ? (
                <small style={tone(stageTone(first))}>
                  <StageGlyph
                    kind={first.kind}
                    milestone={first.milestone ?? undefined}
                    color="var(--stage)"
                    size={14}
                  />
                  <span>
                    {sells
                      ? `${stageName(first, side)} · ${side === "cold" ? "Bulk Import" : "Meta Ads"}`
                      : first.label}
                  </span>
                </small>
              ) : null}
              <small>
                <span>{sells ? "First call pending" : "Contact today"}</span>
              </small>
            </span>
            <span className={styles.call}>
              <Phone size={16} aria-hidden="true" />
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
