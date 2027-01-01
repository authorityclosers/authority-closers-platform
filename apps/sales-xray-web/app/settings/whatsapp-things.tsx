"use client";

/**
 * "Things to send": what the company hands its customers, kept once. A sensible
 * set for its trade stands here with names and words; what is missing asks for
 * one thing, a file, a link or a few words. Sellers send them from a chat with
 * one tap, and AI may only suggest what stands here (chats/things-sheet.tsx).
 */
import { CircleHelp, Package, Plus, Upload } from "lucide-react";
import { useRef, useState, type ChangeEvent, type ReactNode } from "react";

import { checked, DOCUMENT_TYPES } from "../chats/attach-sheet";
import { MessageLook, ThingIcon } from "../chats/message-look";
import {
  about,
  addThing,
  NAME_LETTERS,
  readShelf,
  saveAnswer,
  saveThing,
  TEXT_LETTERS,
  WORDS_LETTERS,
  type Shelf,
  type Thing,
  type ThingChange,
} from "../chats/things-client";
import { SHELF_HREF, useShelf } from "../chats/things-sheet";
import { addMedia } from "../leads/wa-templates/client";
import { notify } from "../notice-center";
import { Empty } from "../ui/kit";
import knob from "../ui/knob.module.css";
import screens from "./app-screens.module.css";
import {
  PhoneAction,
  PhoneFold,
  PhoneLink,
  PhoneRows,
  PhoneRowsGhost,
} from "./phone-rows";
import styles from "./whatsapp-things.module.css";

const ACCEPTS: Record<string, string> = {
  image: "image/jpeg,image/png",
  video: "video/mp4,video/3gpp",
  document: DOCUMENT_TYPES.replace(",audio/*", ""),
};
const accepts = (takes?: string[]) =>
  (takes?.length ? takes : Object.keys(ACCEPTS))
    .map((kind) => ACCEPTS[kind])
    .filter(Boolean)
    .join(",");

const said = (reason: unknown) =>
  reason instanceof Error && reason.message
    ? reason.message
    : "Check your connection and try again.";

/** The row on WhatsApp's own screen. */
export function ThingsRow() {
  return (
    <PhoneLink
      icon={Package}
      tone="leads"
      title="Things to send"
      sub="Price list, brochure, place, links"
      href={SHELF_HREF}
      feature="settings_whatsapp_things_open"
    />
  );
}

/** Does one change; true once the server has it. */
type Save = (work: () => Promise<Shelf>, done?: string) => Promise<boolean>;

/** The one hidden file field behind a button or a row. */
function useFile(onFile: (file: File) => void, takes?: string[]) {
  const input = useRef<HTMLInputElement>(null);
  const chosen = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) void checked(file).then((fits) => fits && onFile(fits));
  };
  return {
    pick: () => input.current?.click(),
    field: (
      <input
        ref={input}
        hidden
        type="file"
        data-shows-file=""
        accept={accepts(takes)}
        aria-label="Choose a file"
        onChange={chosen}
      />
    ),
  };
}

function Field({
  label,
  value,
  feature,
  limit,
  long = false,
  counts = false,
  type,
  placeholder,
  onChange,
}: {
  label: string;
  value: string;
  feature: string;
  limit: number;
  long?: boolean;
  /** So short a limit is said before it is reached. */
  counts?: boolean;
  type?: "url";
  placeholder?: string;
  onChange: (value: string) => void;
}) {
  const common = {
    "data-sx-feature": feature,
    value,
    maxLength: limit,
    placeholder,
  };
  return (
    <label className={screens.field}>
      <span>{label}</span>
      {long ? (
        <textarea
          {...common}
          className={styles.long}
          rows={3}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <input
          {...common}
          inputMode={type}
          autoCapitalize={type ? "none" : undefined}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {counts ? (
        <small className={styles.count}>
          {limit} letters at most
          <span>
            {value.length} of {limit}
          </span>
        </small>
      ) : null}
    </label>
  );
}

function SaveButton({
  busy,
  ready,
  onSave,
}: {
  busy: boolean;
  ready: boolean;
  onSave: () => void;
}) {
  return (
    <button
      data-sx-feature="settings_whatsapp_things_save"
      type="button"
      className={screens.primary}
      disabled={busy || !ready}
      aria-busy={busy || undefined}
      onClick={onSave}
    >
      {busy ? "Saving…" : "Save"}
    </button>
  );
}

/** What it holds now, as it was typed. */
const heldBy = (thing: Thing): string =>
  thing.kind === "place"
    ? [thing.place?.address, thing.place?.link].filter(Boolean).join("\n")
    : (thing.link ?? thing.text ?? "");

const ASKS: Record<Exclude<Thing["kind"], "file">, string> = {
  link: "Link",
  place: "Google Maps link or address",
  text: "Words",
};

/** One thing: its one missing part, or everything about it once it is there. */
function OneThing({
  thing,
  busy,
  save,
}: {
  thing: Thing;
  busy: boolean;
  save: Save;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<{
    held?: string;
    name?: string;
    words?: string;
  }>({});
  const [sending, setSending] = useState(false);
  const put = (change: ThingChange, done?: string) =>
    save(() => saveThing(thing.id, { ...change, seen: thing.mark }), done);
  const file = useFile((next) => {
    setSending(true);
    void save(async () => {
      const kept = await addMedia(next);
      return saveThing(thing.id, { mediaId: kept.id, seen: thing.mark });
    }, `${thing.name} is ready to send`).finally(() => setSending(false));
  }, thing.takes);
  const icon = (
    <span className={styles.tile} aria-hidden="true">
      <ThingIcon thing={thing} size={18} />
    </span>
  );
  const missing = thing.state === "missing";
  if (missing && thing.kind === "file")
    return (
      <>
        <PhoneAction
          face={icon}
          title={thing.name}
          value={sending ? "Adding…" : "Add"}
          adds
          busy={sending}
          disabled={busy}
          label={`Add ${thing.name}`}
          feature="settings_whatsapp_things_add_file"
          onTap={file.pick}
        />
        <li hidden>{file.field}</li>
      </>
    );
  const held = draft.held ?? heldBy(thing);
  const name = draft.name ?? thing.name;
  const words = draft.words ?? thing.words;
  const change: ThingChange = {
    ...(name.trim() !== thing.name ? { name } : {}),
    ...(words.trim() !== thing.words ? { words } : {}),
    ...(thing.kind !== "file" && held.trim() !== heldBy(thing)
      ? { [thing.kind]: held }
      : {}),
  };
  const dirty = Object.keys(change).length > 0;
  return (
    <PhoneFold
      face={icon}
      compact
      title={thing.name}
      sub={missing ? null : about(thing)}
      value={missing ? "Add" : thing.state === "off" ? "Off" : null}
      adds={missing}
      open={open}
      onToggle={setOpen}
      feature="settings_whatsapp_things_thing"
    >
      <div className={styles.inside}>
        {missing ? null : <MessageLook words={words} thing={thing} />}
        {thing.kind === "file" ? (
          <button
            data-sx-feature="settings_whatsapp_things_file"
            type="button"
            className={screens.secondary}
            disabled={busy}
            onClick={file.pick}
          >
            <Upload size={18} aria-hidden="true" />
            {sending ? "Adding…" : "Another file"}
          </button>
        ) : (
          <Field
            label={ASKS[thing.kind]}
            feature="settings_whatsapp_things_part"
            value={held}
            limit={thing.kind === "text" ? TEXT_LETTERS : 1000}
            long={thing.kind !== "link"}
            type={thing.kind === "link" ? "url" : undefined}
            placeholder={thing.id === "instagram" ? "@yourname" : undefined}
            onChange={(value) => setDraft({ ...draft, held: value })}
          />
        )}
        {missing ? null : (
          <>
            <Field
              label="Name"
              feature="settings_whatsapp_things_name"
              value={name}
              limit={NAME_LETTERS}
              counts
              onChange={(value) => setDraft({ ...draft, name: value })}
            />
            <Field
              label="Words that go with it"
              feature="settings_whatsapp_things_words"
              value={words}
              limit={WORDS_LETTERS}
              long
              onChange={(value) => setDraft({ ...draft, words: value })}
            />
          </>
        )}
        {missing || dirty ? (
          <SaveButton
            busy={busy}
            ready={dirty && Boolean(name.trim())}
            onSave={() =>
              void put(
                change,
                missing ? `${thing.name} is ready to send` : undefined,
              ).then((kept) => {
                if (!kept) return;
                setDraft({});
                setOpen(false);
              })
            }
          />
        ) : null}
        {missing ? null : (
          <label className={styles.on}>
            <span>Sellers can send it</span>
            <input
              type="checkbox"
              role="switch"
              className={knob.knob}
              checked={thing.state === "ready"}
              disabled={busy}
              data-sx-feature="settings_whatsapp_things_on"
              onChange={(event) => void put({ on: event.target.checked })}
            />
          </label>
        )}
        {file.field}
      </div>
    </PhoneFold>
  );
}

const WAYS = [
  { kind: "file", label: "File" },
  { kind: "link", label: "Link" },
  { kind: "text", label: "Words" },
] as const;

/** Something of the company's own: a name and its file, link or words. */
function OwnThing({ busy, save }: { busy: boolean; save: Save }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"file" | "link" | "text">("file");
  const [part, setPart] = useState("");
  const [picked, setPicked] = useState<File | null>(null);
  // One thing, one id: a second tap after a lost answer adds no second one.
  const command = useRef<string | null>(null);
  const file = useFile((next) => {
    setPicked(next);
    if (!name)
      setName(next.name.replace(/\.[^.]+$/, "").slice(0, NAME_LETTERS));
  });
  const full = kind === "file" ? picked : part.trim();
  const add = async () => {
    command.current ??= crypto.randomUUID();
    const commandId = command.current;
    const kept = await save(async () => {
      const mediaId =
        kind === "file" && picked ? (await addMedia(picked)).id : undefined;
      return addThing({
        commandId,
        kind,
        name,
        ...(mediaId ? { mediaId } : { [kind]: part }),
      });
    }, `${name.trim()} is ready to send`);
    if (!kept) return;
    command.current = null;
    setName("");
    setPart("");
    setPicked(null);
    setOpen(false);
  };
  return (
    <PhoneFold
      icon={Plus}
      tone="company"
      title="Something of your own"
      open={open}
      onToggle={setOpen}
      feature="settings_whatsapp_things_own"
    >
      <div className={styles.inside}>
        <div className={styles.ways} role="group" aria-label="What it is">
          {WAYS.map((way) => (
            <button
              key={way.kind}
              data-sx-feature="settings_whatsapp_things_own_kind"
              type="button"
              aria-pressed={kind === way.kind}
              onClick={() => {
                setKind(way.kind);
                setPart("");
              }}
            >
              {way.label}
            </button>
          ))}
        </div>
        {kind === "file" ? (
          <button
            data-sx-feature="settings_whatsapp_things_own_file"
            type="button"
            className={screens.secondary}
            disabled={busy}
            onClick={file.pick}
          >
            <Upload size={18} aria-hidden="true" />
            <span className={styles.filename}>
              {picked?.name ?? "Choose a file"}
            </span>
          </button>
        ) : (
          <Field
            label={ASKS[kind]}
            feature="settings_whatsapp_things_own_part"
            value={part}
            limit={kind === "text" ? TEXT_LETTERS : 1000}
            long={kind === "text"}
            type={kind === "link" ? "url" : undefined}
            onChange={setPart}
          />
        )}
        <Field
          label="Name"
          feature="settings_whatsapp_things_own_name"
          value={name}
          limit={NAME_LETTERS}
          counts
          onChange={setName}
        />
        <SaveButton
          busy={busy}
          ready={Boolean(full && name.trim())}
          onSave={() => void add()}
        />
        {file.field}
      </div>
    </PhoneFold>
  );
}

function Question({
  question,
  answer,
  busy,
  save,
}: {
  /** None: one they write themselves. */
  question: string | null;
  answer: string;
  busy: boolean;
  save: Save;
}) {
  const [open, setOpen] = useState(false);
  const [asked, setAsked] = useState(question ?? "");
  const [draft, setDraft] = useState(answer);
  const dirty = draft.trim() !== answer || asked.trim() !== (question ?? "");
  return (
    <PhoneFold
      icon={question ? CircleHelp : Plus}
      tone={question ? "me" : "company"}
      title={question ?? "Another question"}
      sub={answer || null}
      value={question && !answer ? "Answer" : null}
      adds={!answer}
      open={open}
      onToggle={setOpen}
      feature="settings_whatsapp_things_question"
    >
      <div className={styles.inside}>
        {answer || !question ? (
          <Field
            label="Question"
            feature="settings_whatsapp_things_question_words"
            value={asked}
            limit={300}
            onChange={setAsked}
          />
        ) : null}
        <Field
          label="Your answer"
          feature="settings_whatsapp_things_answer"
          value={draft}
          limit={TEXT_LETTERS}
          long
          onChange={setDraft}
        />
        <SaveButton
          busy={busy}
          ready={
            dirty && Boolean(asked.trim()) && Boolean(draft.trim() || answer)
          }
          onSave={() =>
            void save(() =>
              saveAnswer({
                question: asked,
                answer: draft,
                ...(question ? { was: question } : {}),
              }),
            ).then((kept) => {
              if (!kept) return;
              setOpen(false);
              if (question) return;
              setAsked("");
              setDraft("");
            })
          }
        />
      </div>
    </PhoneFold>
  );
}

export function ThingsToSend() {
  const { shelf: read, failed, again } = useShelf(true);
  const [changed, setChanged] = useState<Shelf | null>(null);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const shelf = changed ?? read;
  const save: Save = async (work, done) => {
    if (working.current) return false;
    working.current = true;
    setBusy(true);
    try {
      setChanged(await work());
      if (done) notify({ id: "wa-things", tone: "success", title: done });
      return true;
    } catch (reason) {
      notify({
        id: "wa-things",
        tone: "error",
        title: "Not saved",
        message: said(reason),
      });
      // Somebody else may have changed it: what stands there now.
      await readShelf().then(setChanged, () => undefined);
      return false;
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  if (!shelf)
    return failed ? (
      <Empty
        data-sx-feature="settings_whatsapp_things_again"
        icon={Package}
        title="This list didn’t load"
        action={{ label: "Try again", onClick: again }}
      />
    ) : (
      <PhoneRowsGhost rows={[6]} label="Loading things to send" />
    );
  if (!shelf.canManage)
    return (
      <Empty
        icon={Package}
        title="Your manager fills this list"
        text="Open a chat to send from it."
      />
    );
  const rows = (things: Thing[]): ReactNode =>
    things.map((thing) => (
      <OneThing key={thing.id} thing={thing} busy={busy} save={save} />
    ));
  const there = shelf.things.filter((one) => one.state !== "missing");
  const missing = shelf.things.filter((one) => one.state === "missing");
  return (
    <div className={screens.screen}>
      <p className={screens.quiet}>
        Sellers send these from a chat with one tap. AI suggests only what is
        here.
      </p>
      {there.length ? <PhoneRows label="Ready">{rows(there)}</PhoneRows> : null}
      <PhoneRows label={there.length ? "Add more" : "Add"}>
        {rows(missing)}
        <OwnThing busy={busy} save={save} />
      </PhoneRows>
      <PhoneRows label="Questions people ask">
        {shelf.questions.map((one) => (
          <Question
            key={`${one.id} ${one.mark}`}
            question={one.name}
            answer={one.text ?? ""}
            busy={busy}
            save={save}
          />
        ))}
        {shelf.unanswered.map((one) => (
          <Question
            key={one}
            question={one}
            answer=""
            busy={busy}
            save={save}
          />
        ))}
        <Question question={null} answer="" busy={busy} save={save} />
      </PhoneRows>
    </div>
  );
}
