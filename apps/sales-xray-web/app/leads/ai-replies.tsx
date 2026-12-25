"use client";

/**
 * AI replies in the CRM.
 *
 * - Settings → Integrations → AI replies (owners and admins): off, suggest (a seller
 *   reviews each draft and taps send; the default) or auto (sent within the
 *   guardrails), the channels, whether prices may be quoted, and the business profile
 *   the AI may answer from (what you do, your services, FAQs, notes).
 * - In a lead's conversation: "Suggest a reply" fills the reply box with a draft, or
 *   says why a person should answer instead. The draft is written in the background
 *   (by the AI replies runner); the button asks every couple of seconds until it is
 *   ready. Nothing shows while AI replies are paused.
 */

import {
  Bot,
  Building2,
  CalendarCheck,
  Check,
  ChevronDown,
  CircleOff,
  IndianRupee,
  MessageSquareText,
  PenLine,
  Plus,
  Sparkles,
  Timer,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { LATE_WORDS, type Put } from "../chats/ai-words";
import { notify } from "../notice-center";
import { OnOff } from "../organisation/setup/on-off";
import {
  PhoneChoice,
  PhoneFold,
  PhoneRows,
  PhoneRowsGhost,
} from "../settings/phone-rows";
import { BrandTile } from "../ui/brand-tile";
import { useDesk } from "../ui/desk";
import { Button, Field, Segmented } from "../ui/kit";
import {
  AppCard,
  AppCardSkeleton,
  AppLogo,
  cardStyles,
  Group,
  SaveBar,
  StatusPill,
  SubCard,
  SwitchRow,
} from "./app-card";
import {
  draftReply,
  draftStatus,
  HANDOFF_WORDS,
  leadAi,
  tryReply,
  tryStatus,
  type AiChannel,
  type AiDraft,
  type AiLeadState,
  type AiReach,
  type AiSettings,
} from "./ai-replies-client";
import { LeadsError } from "./leads-client";
import aiStyles from "./ai-replies.module.css";
import styles from "./leads.module.css";
import { waCall } from "./whatsapp-client";

const MODES: { value: AiSettings["mode"]; label: string; hint: string }[] = [
  { value: "off", label: "Off", hint: "No AI drafts or replies." },
  {
    value: "suggest",
    label: "Suggest",
    hint: "The AI drafts a reply; a seller reads it and taps send.",
  },
  {
    value: "auto",
    label: "Auto",
    hint: "The AI answers by itself within the rules, and hands to a person when it should.",
  },
];
/** The same three on a phone: a mark and a few words each. */
const MODE_ROWS: Record<
  AiSettings["mode"],
  { icon: LucideIcon; words: string }
> = {
  off: { icon: CircleOff, words: "No AI drafts" },
  suggest: { icon: PenLine, words: "AI drafts, a seller sends" },
  auto: { icon: Bot, words: "AI answers, hands over when unsure" },
};
const REACHES: {
  value: AiReach;
  label: string;
  icon: LucideIcon;
  words: string;
  hint: string;
}[] = [
  {
    value: "answers",
    label: "Only answers",
    icon: MessageSquareText,
    words: "Answers what they ask",
    hint: "It answers what they ask, and nothing more.",
  },
  {
    value: "leads",
    label: "Leads to the next step",
    icon: CalendarCheck,
    words: "Asks, then offers two free times",
    hint: "It asks one thing at a time, then offers a call or a visit at two free times. When they pick one, it is on the lead. When they want to buy, you close.",
  },
];
const CHANNEL_LABELS: Record<AiChannel, string> = {
  whatsapp: "WhatsApp",
  messenger: "Messenger",
  instagram: "Instagram",
};

const TITLE = "AI replies";
const LOGO = <AppLogo icon={Sparkles} />;

// One line of what it does; the rest folds under "How it works" (owner bug
// #46, 27 Oct 2026: "overflowing everything here … bad ux").
const SUMMARY = "Answers your leads' messages from your business profile.";
const HOW_IT_WORKS =
  "It replies on WhatsApp, Messenger and Instagram, only about your business and only from what you write here, in the lead's own language. It hands the chat to a person on complaints, price talk, anything it can't answer from your profile, or when they ask for a person, and stops when they say STOP.";

const AFTER_MINUTES = [1, 5, 15, 30, 60];

/** How long a person has before AI answers in their place: complaints, money and
 *  what else only a person may answer never go back by themselves. */
function BackTimes({
  settings,
  onChange,
}: {
  settings: AiSettings;
  onChange: (patch: Partial<AiSettings>) => void;
}) {
  const rows = [
    ["Minutes in working hours", "backIn", settings.backIn],
    ["Minutes after work", "backOut", settings.backOut],
  ] as const;
  return (
    <div className={aiStyles.back}>
      <p className={aiStyles.modeHint}>
        When a person has the chat and doesn&apos;t answer, AI does after this
        many minutes. Complaints and payments stay with a person.
      </p>
      {rows.map(([label, key, value]) =>
        value === undefined ? null : (
          <div key={key}>
            <span>{label}</span>
            <Segmented
              label={label}
              value={String(value)}
              items={[...new Set([...AFTER_MINUTES, value])]
                .sort((a, b) => a - b)
                .map((minutes) => ({
                  key: String(minutes),
                  label: `${minutes}`,
                }))}
              onChange={(minutes) => onChange({ [key]: Number(minutes) })}
            />
          </div>
        ),
      )}
    </div>
  );
}

/** How much of the business profile the AI can answer from (of 4 parts). */
function profileParts(settings: AiSettings): number {
  return (
    [settings.businessName, settings.about, settings.offerings].filter((part) =>
      part.trim(),
    ).length +
    (settings.faqs.some((faq) => faq.question.trim() && faq.answer.trim())
      ? 1
      : 0)
  );
}

/**
 * The business profile, folded to one row that says how much is filled; a
 * tap opens it (v1.96: it no longer opens by itself, so the page stays short).
 */
function ProfileFold({
  filled,
  children,
}: {
  filled: number;
  children: ReactNode;
}) {
  // Folded by default, one row (v1.96 device polish): it opens on a tap.
  const [open] = useState(false);
  return (
    <details className={aiStyles.fold} open={open}>
      <summary>
        <span className={aiStyles.foldTitle}>
          <strong>Your business profile</strong>
          <small>
            {filled} of 4 parts filled · the AI answers only from it
          </small>
          <span className={aiStyles.meter} aria-hidden="true">
            <i style={{ width: `${(filled / 4) * 100}%` }} />
          </span>
        </span>
        <ChevronDown size={18} aria-hidden="true" />
      </summary>
      <div className={`${aiStyles.foldBody} ${aiStyles.answers}`}>
        {children}
      </div>
    </details>
  );
}

export function AiRepliesSettings() {
  const desk = useDesk();
  const [base, setBase] = useState<AiSettings | null>(null);
  const [form, setForm] = useState<AiSettings | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let live = true;
    waCall<AiSettings>("/ai-replies/settings")
      .then((data) => {
        if (!live) return;
        const ok = data && Array.isArray(data.faqs) ? data : null;
        setBase(ok);
        setForm(ok);
        setLoaded(true);
      })
      .catch(() => {
        if (live) setLoaded(true);
      });
    return () => {
      live = false;
    };
  }, []);

  if (!loaded && !desk)
    return <PhoneRowsGhost rows={[3, 4, 1]} label="Loading AI replies" />;
  if (!loaded) return <AppCardSkeleton title={TITLE} logo={LOGO} lines={3} />;
  if (!form || !base) return null;

  const dirty = JSON.stringify(form) !== JSON.stringify(base);
  const save = async () => {
    setBusy(true);
    try {
      const next = await waCall<AiSettings>("/ai-replies/settings", {
        method: "PUT",
        // Only what this page sets: the server refuses what it says itself.
        body: JSON.stringify({
          mode: form.mode,
          channels: form.channels,
          quotePrices: form.quotePrices,
          businessName: form.businessName,
          about: form.about,
          offerings: form.offerings,
          faqs: form.faqs,
          // An answer added from the shelf since this page opened stays.
          faqsWere: base.faqs,
          notes: form.notes,
          backIn: form.backIn,
          backOut: form.backOut,
          reach: form.reach,
        }),
      });
      setBase(next);
      setForm(next);
      setSaved(true);
    } catch (reason) {
      notify({
        id: "ai-replies-settings",
        tone: "error",
        title: "Not saved",
        message:
          reason instanceof LeadsError
            ? reason.message
            : "That didn't work. Try again.",
      });
    } finally {
      setBusy(false);
    }
  };
  const set = (patch: Partial<AiSettings>) => {
    setSaved(false);
    setForm({ ...form, ...patch });
  };

  const profile = (
    <>
      <Group
        title="About your business"
        hint={desk ? "Plain sentences work best." : undefined}
      >
        <label className={cardStyles.field}>
          <span className={cardStyles.fieldLabel}>
            <strong>Business name</strong>
          </span>
          <input
            value={form.businessName}
            maxLength={200}
            onChange={(event) => set({ businessName: event.target.value })}
          />
        </label>
        <label className={cardStyles.field}>
          <span className={cardStyles.fieldLabel}>
            <strong>What you do</strong>
            <small>
              Where you are, your hours, what a lead can do next (visit, call,
              book).
            </small>
          </span>
          <textarea
            value={form.about}
            maxLength={4000}
            rows={3}
            onChange={(event) => set({ about: event.target.value })}
          />
        </label>
        <label className={cardStyles.field}>
          <span className={cardStyles.fieldLabel}>
            <strong>Products and services</strong>
          </span>
          <textarea
            value={form.offerings}
            maxLength={4000}
            rows={3}
            onChange={(event) => set({ offerings: event.target.value })}
          />
        </label>
      </Group>
      <Group title="Questions leads ask">
        {form.faqs.map((faq, index) => (
          <fieldset key={index} className={cardStyles.sub}>
            <div className={cardStyles.subHead}>
              <div className={cardStyles.subTitle}>
                <strong>Question {index + 1}</strong>
              </div>
              <button
                type="button"
                className={cardStyles.quiet}
                data-danger=""
                aria-label="Remove question"
                onClick={() =>
                  set({ faqs: form.faqs.filter((_, i) => i !== index) })
                }
              >
                <Trash2 size={14} aria-hidden="true" />
                Remove
              </button>
            </div>
            <label className={cardStyles.field}>
              <span className={cardStyles.fieldLabel}>
                <strong>They ask</strong>
              </span>
              <input
                value={faq.question}
                maxLength={300}
                onChange={(event) =>
                  set({
                    faqs: form.faqs.map((f, i) =>
                      i === index ? { ...f, question: event.target.value } : f,
                    ),
                  })
                }
              />
            </label>
            <label className={cardStyles.field}>
              <span className={cardStyles.fieldLabel}>
                <strong>You answer</strong>
              </span>
              <textarea
                value={faq.answer}
                maxLength={1000}
                rows={2}
                onChange={(event) =>
                  set({
                    faqs: form.faqs.map((f, i) =>
                      i === index ? { ...f, answer: event.target.value } : f,
                    ),
                  })
                }
              />
            </label>
          </fieldset>
        ))}
        <div>
          <button
            type="button"
            className={cardStyles.secondary}
            disabled={form.faqs.length >= 40}
            onClick={() =>
              set({ faqs: [...form.faqs, { question: "", answer: "" }] })
            }
          >
            <Plus size={14} aria-hidden="true" />
            Add a question
          </button>
        </div>
      </Group>
      <label className={cardStyles.field}>
        <span className={cardStyles.fieldLabel}>
          <strong>Anything else the AI should know</strong>
          <small>Optional.</small>
        </span>
        <textarea
          value={form.notes}
          maxLength={4000}
          rows={2}
          onChange={(event) => set({ notes: event.target.value })}
        />
      </label>
    </>
  );
  const bar = (
    <SaveBar
      dirty={dirty}
      busy={busy}
      saved={saved}
      onSave={() => void save()}
      onDiscard={() => setForm(base)}
    />
  );
  const filled = profileParts(base);
  const tries = base.available && base.ready && !base.paused;
  const setChannel = (channel: AiChannel, on: boolean) =>
    set({
      channels: on
        ? [...form.channels, channel]
        : form.channels.filter((c) => c !== channel),
    });

  const comesBack = form.mode === "auto" && form.backIn !== undefined;

  // A phone: how it helps, where, and what it may say, as rows that open in
  // place (owner, 18 Dec 2026).
  if (!desk)
    return (
      <div className={aiStyles.phone}>
        <PhoneRows
          label={
            !form.available
              ? "Coming soon, your choices are kept"
              : base.paused && base.mode !== "off"
                ? "Paused for now"
                : undefined
          }
          name="How it helps"
        >
          {MODES.map((mode) => (
            <PhoneChoice
              feature="settings_ai_replies_mode"
              key={mode.value}
              icon={MODE_ROWS[mode.value].icon}
              tone={mode.value === "off" ? "me" : "leads"}
              title={mode.label}
              sub={MODE_ROWS[mode.value].words}
              picked={form.mode === mode.value}
              onPick={() => set({ mode: mode.value })}
            />
          ))}
        </PhoneRows>
        {form.mode !== "off" && form.reach ? (
          <PhoneRows name="How far it goes">
            {REACHES.map((reach) => (
              <PhoneChoice
                feature="settings_ai_replies_reach"
                key={reach.value}
                icon={reach.icon}
                tone="leads"
                title={reach.label}
                sub={reach.words}
                picked={form.reach === reach.value}
                onPick={() => set({ reach: reach.value })}
              />
            ))}
          </PhoneRows>
        ) : null}
        {comesBack ? (
          <PhoneRows name="AI comes back">
            <PhoneFold
              icon={Timer}
              tone="leads"
              title="AI comes back"
              value={`${form.backIn}\u00a0min`}
            >
              <BackTimes settings={form} onChange={set} />
            </PhoneFold>
          </PhoneRows>
        ) : null}
        <PhoneRows name="Where it answers">
          {(Object.keys(CHANNEL_LABELS) as AiChannel[]).map((channel) => (
            <PhoneFold
              key={channel}
              face={<AppLogo brands={[channel]} size={30} />}
              compact
              title={CHANNEL_LABELS[channel]}
              open={false}
              control={
                <OnOff
                  feature="settings_ai_replies_channel"
                  label={CHANNEL_LABELS[channel]}
                  on={form.channels.includes(channel)}
                  onChange={(on) => setChannel(channel, on)}
                />
              }
            />
          ))}
          <PhoneFold
            icon={IndianRupee}
            tone="leads"
            title="Give prices as written"
            open={false}
            control={
              <OnOff
                feature="settings_ai_replies_prices"
                label="Give prices as written"
                on={form.quotePrices}
                onChange={(on) => set({ quotePrices: on })}
              />
            }
          />
        </PhoneRows>
        <PhoneRows name="What it answers from">
          <PhoneFold
            icon={Building2}
            tone="company"
            title="Your business"
            value={`${filled} of 4`}
            wants={filled < 4}
          >
            <div className={`${aiStyles.profile} ${aiStyles.answers}`}>
              {profile}
            </div>
          </PhoneFold>
          {tries ? (
            <PhoneFold icon={MessageSquareText} tone="calls" title="Try it">
              <TryIt />
            </PhoneFold>
          ) : null}
        </PhoneRows>
        {bar}
      </div>
    );

  return (
    <AppCard
      logo={LOGO}
      title={TITLE}
      status={
        !form.available ? (
          <StatusPill>Coming soon</StatusPill>
        ) : base.paused && base.mode !== "off" ? (
          <StatusPill tone="warn">Paused for now</StatusPill>
        ) : base.mode === "off" ? (
          <StatusPill>Off</StatusPill>
        ) : base.ready ? (
          <StatusPill tone="good">
            {base.mode === "auto"
              ? "Answering by itself"
              : "Suggesting replies"}
          </StatusPill>
        ) : (
          <StatusPill tone="warn">Add your business profile</StatusPill>
        )
      }
      summary={SUMMARY}
    >
      {!form.available ? (
        // Coming soon: the settings are kept, and used on the day it opens
        // (owner bug #46: the controls looked live).
        <p className={aiStyles.ready}>
          Ready for launch: we&apos;ll use these settings when AI replies opens.
        </p>
      ) : null}
      <details className={aiStyles.how}>
        <summary>
          How it works
          <ChevronDown size={18} aria-hidden="true" />
        </summary>
        <p>{HOW_IT_WORKS}</p>
      </details>
      <Group title="How it helps">
        <div className={aiStyles.mode}>
          <Segmented
            label="How it helps"
            value={form.mode}
            items={MODES.map((mode) => ({
              key: mode.value,
              label: mode.label,
            }))}
            onChange={(mode) => set({ mode })}
          />
        </div>
        <p className={aiStyles.modeHint}>
          {MODES.find((mode) => mode.value === form.mode)?.hint}
        </p>
        {comesBack ? <BackTimes settings={form} onChange={set} /> : null}
      </Group>
      {form.mode !== "off" && form.reach ? (
        <Group title="How far it goes">
          <div className={aiStyles.mode}>
            <Segmented
              label="How far it goes"
              value={form.reach}
              items={REACHES.map((reach) => ({
                key: reach.value,
                label: reach.label,
              }))}
              onChange={(reach) => set({ reach })}
            />
          </div>
          <p className={aiStyles.modeHint}>
            {REACHES.find((reach) => reach.value === form.reach)?.hint}
          </p>
        </Group>
      ) : null}
      <Group title="Where it answers">
        <div className={aiStyles.channels} role="group" aria-label="Channels">
          {(Object.keys(CHANNEL_LABELS) as AiChannel[]).map((channel) => (
            // One equal tile per channel: its mark, its name and a tick when
            // on; the name never runs past the tile (owner bug #102, 29 Oct
            // 2026: "messenger icon is also overflowing the text").
            <label key={channel} className={aiStyles.channel}>
              <input
                type="checkbox"
                className={aiStyles.channelInput}
                checked={form.channels.includes(channel)}
                onChange={(event) => setChannel(channel, event.target.checked)}
              />
              <BrandTile brands={[channel]} size={30} />
              <span className={aiStyles.channelName}>
                {CHANNEL_LABELS[channel]}
              </span>
              <span className={aiStyles.channelTick} aria-hidden="true">
                <Check size={11} strokeWidth={3.2} />
              </span>
            </label>
          ))}
        </div>
        <SwitchRow
          label="Give prices as written"
          hint={
            form.mode === "auto" && form.reach === "leads"
              ? "A price you wrote goes out as written. Never discounts."
              : "Only in drafts you check and send. Never discounts."
          }
          checked={form.quotePrices}
          onChange={(on) => set({ quotePrices: on })}
        />
      </Group>
      <ProfileFold filled={filled}>{profile}</ProfileFold>
      {bar}
      {tries ? (
        <SubCard
          title="Try it"
          meta="Type a message a lead might send and see the reply it would draft. Nothing is sent."
        >
          <TryIt />
        </SubCard>
      ) : null}
    </AppCard>
  );
}

const POLL_MS = 1500;
const POLL_TRIES = 30;

/** Ask again every POLL_MS until a queued draft is written (or we stop waiting). */
async function untilWritten(
  first: AiDraft,
  again: (replyId: string) => Promise<AiDraft>,
): Promise<AiDraft> {
  let answer = first;
  for (
    let tries = 0;
    answer.status === "queued" && answer.replyId && tries < POLL_TRIES;
    tries += 1
  ) {
    await new Promise((done) => setTimeout(done, POLL_MS));
    answer = await again(answer.replyId);
  }
  return answer;
}

/** The AI's answer in the seller's words: the draft, or why a person should answer. */
function answerWords(answer: AiDraft): string {
  if (answer.status === "queued") return HANDOFF_WORDS.failed;
  if (answer.status === "paused" || answer.status === "failed")
    return answer.words || HANDOFF_WORDS.failed;
  if (answer.reason === "thanks") return answer.words || HANDOFF_WORDS.thanks;
  return `A person should answer. ${answer.words || HANDOFF_WORDS[answer.reason ?? ""] || ""}`.trim();
}

/**
 * "Try it" in Settings: type a message a lead might send and see the reply the AI
 * would draft from this profile. Nothing is sent to anyone.
 */
function TryIt() {
  const [message, setMessage] = useState("");
  const [answer, setAnswer] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    setAnswer(null);
    try {
      const done = await untilWritten(
        await tryReply({ message: message.trim() }),
        tryStatus,
      );
      setAnswer(
        done.status === "drafted" && done.draft
          ? `AI draft: ${done.draft}`
          : answerWords(done),
      );
    } catch (reason) {
      setAnswer(
        reason instanceof LeadsError ? reason.message : "That didn't work.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={styles.aiSuggest}>
      <Field label="Try it: a message a lead might send">
        <textarea
          value={message}
          maxLength={500}
          rows={2}
          onChange={(event) => setMessage(event.target.value)}
        />
      </Field>
      <Button variant="ghost" disabled={busy || !message.trim()} onClick={run}>
        <Sparkles size={14} aria-hidden="true" />
        {busy ? "Thinking…" : "Try it"}
      </Button>
      <p className={styles.hint}>Nothing is sent to anyone.</p>
      {answer ? (
        <p className={styles.hint} role="status">
          {answer}
        </p>
      ) : null}
    </div>
  );
}

/**
 * "Suggest a reply" beside a reply box: puts the AI's draft in the box, or says why
 * a person should answer instead. Shows nothing when AI replies are off.
 */
export function SuggestReply({
  leadId,
  channel,
  accountId,
  said,
  onDraft,
}: {
  leadId: string;
  channel: AiChannel;
  accountId?: string | null;
  /** The chat's newest words (chats/said.ts): a note is about these alone. */
  said?: string;
  /** Says why it stays out: they wrote again, or were answered, meanwhile; or
   *  that it stands above the box (chats/other-draft.tsx). */
  onDraft: (text: string) => Put;
}) {
  const [note, setNote] = useState<string | null>(null);
  const [about, setAbout] = useState(said);
  if (about !== said) {
    setAbout(said);
    setNote(null);
  }
  const [busy, setBusy] = useState(false);
  const ask = async () => {
    setBusy(true);
    setNote(null);
    try {
      // Queued: the draft is written in the background; ask until it is ready.
      const answer = await untilWritten(
        await draftReply(leadId, { channel, accountId }),
        (replyId) => draftStatus(leadId, replyId),
      );
      if (answer.draft && !answer.handoff && answer.status !== "queued") {
        const put = onDraft(answer.draft);
        setNote(
          put === "beside"
            ? null
            : put
              ? LATE_WORDS[put]
              : "AI draft: read it, change anything, then send.",
        );
      } else {
        setNote(
          `${answerWords(answer)}${answer.earlier ? " Tap again to ask once more." : ""}`,
        );
      }
    } catch (reason) {
      setNote(
        reason instanceof LeadsError ? reason.message : "That didn't work.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={styles.aiSuggest}>
      <Button variant="ghost" disabled={busy} onClick={ask}>
        <Sparkles size={14} aria-hidden="true" />
        {busy ? "Thinking…" : "Suggest a reply"}
      </Button>
      {note ? (
        <p className={styles.hint} role="status">
          {note}
        </p>
      ) : null}
    </div>
  );
}

/** This lead's AI state: the mode, its channels, and recent hand-offs to a person;
 *  read again when something new is said (`said`). */
export function useLeadAi(leadId: string, said = ""): AiLeadState | null {
  const [state, setState] = useState<AiLeadState | null>(null);
  useEffect(() => {
    let live = true;
    leadAi(leadId)
      .then(
        (data) =>
          live && setState(data && Array.isArray(data.handoffs) ? data : null),
      )
      .catch(() => live && setState(null));
    return () => {
      live = false;
    };
  }, [leadId, said]);
  return state;
}

/** The AI's help for one reply box: a hand-off note, and Suggest a reply. */
export function AiHelp({
  ai,
  leadId,
  channel,
  accountId,
  said,
  onDraft,
}: {
  ai: AiLeadState | null;
  leadId: string;
  channel: AiChannel;
  accountId?: string | null;
  said?: string;
  onDraft: (text: string) => Put;
}) {
  if (!ai?.available || ai.mode === "off" || !ai.channels.includes(channel))
    return null;
  // Nobody waits for an answer: nothing to ask for (an older server doesn't say).
  const suggest =
    ai.ready && !ai.paused && ai.turns?.[channel]?.newestId !== null;
  const handoff = ai.handoffs.find((item) => item.channel === channel);
  return (
    <>
      {handoff ? (
        <p className={styles.aiHandoff} role="status">
          A person should answer:{" "}
          {HANDOFF_WORDS[handoff.reason] ?? handoff.reason}
        </p>
      ) : null}
      {suggest ? (
        <SuggestReply
          leadId={leadId}
          channel={channel}
          accountId={accountId}
          said={said}
          onDraft={onDraft}
        />
      ) : null}
    </>
  );
}
