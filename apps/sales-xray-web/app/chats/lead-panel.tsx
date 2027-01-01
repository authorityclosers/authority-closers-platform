"use client";

/**
 * The lead beside the chat: who they are, where they came from, who has them,
 * their notes, and one Call button. On a computer it sits to the right of the
 * chat; on a phone it opens as a sheet from the bottom. Calls go through the
 * lead desk (/leads#lead=<id>&call=1), so every call is logged the same way.
 */

import { ExternalLink, Phone, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { sourceText } from "../leads/desk-view";
import { useDraft, wordsLeft } from "../leads/drafts";
import { AsksToBuy } from "../leads/lists/asks-to-buy";
import {
  addNote,
  ago,
  dialPhone,
  displayPhone,
  LeadsError,
  readLead,
  reassign,
  when,
  type LeadDetail,
  noCallsTo,
} from "../leads/leads-client";
import { NoCalls } from "../leads/permission";
import { notify } from "../notice-center";
import { SlideText } from "../report-library/call-parts";
import { useOnPhone } from "../ui/desk";
import { Avatar, Badge, Skeleton } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import styles from "./chats.module.css";
import { useLeadLink } from "../leads/use-lead-link";

const NOTES_SHOWN = 5;

export function PanelSkeleton() {
  return (
    <div className={styles.panelBody} aria-hidden="true">
      <div className={styles.panelHead}>
        <Skeleton width={52} height={52} />
        <span>
          <Skeleton width="70%" height={16} />
          <Skeleton width="50%" height={20} />
        </span>
      </div>
      <Skeleton height={48} />
      {[0, 1, 2, 3].map((key) => (
        <Skeleton key={key} height={14} width={`${80 - key * 10}%`} />
      ))}
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

const PICK_SHOWN = 40;

/** A seller's face, before their name. */
function Face({ id, name }: { id: string; name: string }) {
  return (
    <Avatar
      name={name}
      photoUrl={`/v1/people/${encodeURIComponent(id)}/photo`}
      size={20}
    />
  );
}

/**
 * Who has the lead, and for managers a seller picker that finds by name
 * (orchestrator's dev pass, 20 Oct: 60+ names in a plain list).
 */
export function Owner({
  detail,
  onChanged,
}: {
  detail: LeadDetail;
  onChanged: (next: LeadDetail) => void;
}) {
  const [open, setOpen] = useState(false);
  const [find, setFind] = useState("");
  const phone = useOnPhone();
  const [busy, setBusy] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) search.current?.focus();
  }, [open]);
  const lead = detail.lead;
  const face =
    lead.owner_person_id && lead.owner_name ? (
      <Face
        key={lead.owner_person_id}
        id={lead.owner_person_id}
        name={lead.owner_name}
      />
    ) : null;
  if (!detail.can_assign)
    return (
      <span className={styles.ownerLine}>
        {face}
        <span>{lead.owner_name ?? "Not assigned yet"}</span>
      </span>
    );
  const needle = find.trim().toLocaleLowerCase();
  const others = detail.reps.filter(
    (rep) =>
      rep.person_id !== lead.owner_person_id &&
      (!needle || rep.name.toLocaleLowerCase().includes(needle)),
  );
  const move = async (personId: string) => {
    setBusy(true);
    try {
      onChanged(await reassign(lead, personId));
      setOpen(false);
      setFind("");
    } catch (reason) {
      notify({
        id: "chats-reassign",
        tone: "error",
        title: "Not moved",
        message:
          reason instanceof LeadsError
            ? reason.message
            : "That didn't work. Try again.",
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={styles.ownerField}>
      <button
        data-sx-feature="chats_owner_picker_open"
        type="button"
        className={styles.ownerButton}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {face}
        {phone ? (
          <SlideText>{lead.owner_name ?? "Not assigned yet"}</SlideText>
        ) : (
          <span>{lead.owner_name ?? "Not assigned yet"}</span>
        )}
        <small>{open ? "Close" : "Change"}</small>
      </button>
      {open ? (
        <div
          className={styles.ownerPicker}
          data-sx-feature="chats_owner_picker"
          data-sx-overlay=""
        >
          <input
            data-sx-feature="chats_owner_search"
            data-sx-search=""
            data-sx-results={others.length}
            ref={search}
            type="search"
            aria-label="Find a seller"
            placeholder="Find a seller"
            value={find}
            onChange={(event) => setFind(event.target.value)}
          />
          {others.length ? (
            <ul aria-label="Sellers">
              {others.slice(0, PICK_SHOWN).map((rep) => (
                <li key={rep.person_id}>
                  <button
                    data-sx-feature="chats_owner_assign"
                    data-sx-value="custom"
                    type="button"
                    disabled={busy}
                    onClick={() => void move(rep.person_id)}
                  >
                    <Face id={rep.person_id} name={rep.name} />
                    <span>{rep.name}</span>
                    <small>
                      {rep.open_leads} open
                      {rep.available ? "" : " · away"}
                    </small>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.panelQuiet}>No seller by that name.</p>
          )}
          {others.length > PICK_SHOWN ? (
            <p className={styles.panelQuiet}>
              {others.length - PICK_SHOWN} more: type part of a name.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function Notes({
  detail,
  onChanged,
}: {
  detail: LeadDetail;
  onChanged: (next: LeadDetail) => void;
}) {
  // The lead's own note draft: closing the lead, or opening it in full, keeps
  // what was written.
  const [text, setText] = useDraft(`note:${detail.lead.lead_id}`);
  const [busy, setBusy] = useState(false);
  // While a note is saving, the box as it is now; a second tap adds nothing.
  const saving = useRef<string | null>(null);
  const notes = detail.events
    .filter((event) => event.kind === "note" && event.note)
    .sort((a, b) => (a.at < b.at ? 1 : -1))
    .slice(0, NOTES_SHOWN);
  const save = async () => {
    const words = text.trim();
    if (!words || saving.current !== null) return;
    saving.current = text;
    setBusy(true);
    try {
      onChanged(await addNote(detail.lead.lead_id, words));
      setText(wordsLeft(saving.current, text));
    } catch (reason) {
      // Safe on this phone and sent by itself, as in the lead's own note box:
      // the words left here would be saved a second time.
      const kept = reason instanceof LeadsError && reason.kept;
      if (kept) setText(wordsLeft(saving.current, text));
      notify({
        id: "chats-note",
        tone: kept ? "info" : "error",
        title: kept ? "Note saved on this phone" : "Note not saved",
        message:
          reason instanceof LeadsError
            ? reason.message
            : "That didn't work. Try again.",
      });
    } finally {
      saving.current = null;
      setBusy(false);
    }
  };
  return (
    <section className={styles.panelNotes} aria-label="Notes">
      <h3>Notes</h3>
      {detail.can_edit ? (
        <div className={styles.noteBox}>
          <textarea
            data-sx-feature="chats_lead_add_a_note"
            aria-label="Add a note"
            placeholder="Add a note"
            rows={2}
            maxLength={2000}
            value={text}
            onChange={(event) => {
              if (saving.current !== null) saving.current = event.target.value;
              setText(event.target.value);
            }}
          />
          {text.trim() ? (
            <button
              data-sx-feature="chats_lead_save"
              type="button"
              className={styles.noteSave}
              disabled={busy}
              onClick={() => void save()}
            >
              {busy ? "Saving…" : "Save note"}
            </button>
          ) : null}
        </div>
      ) : null}
      {notes.length ? (
        <ol>
          {notes.map((note, index) => (
            <li key={`${note.at}-${index}`}>
              <p>{note.note}</p>
              <small>
                {note.actor_name ? `${note.actor_name} · ` : ""}
                {ago(note.at)}
              </small>
            </li>
          ))}
        </ol>
      ) : (
        <p className={styles.panelQuiet}>No notes yet.</p>
      )}
    </section>
  );
}

/** The lead beside a chat, read once; `again` after it failed. */
export function useLead(leadId: string) {
  const [detail, setDetail] = useState<LeadDetail | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [round, setRound] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    readLead(leadId, controller.signal)
      .then((next) => {
        setDetail(next);
        setFailed(null);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setFailed(
          reason instanceof LeadsError
            ? reason.message
            : "This lead didn't load. Try again.",
        );
      });
    return () => controller.abort();
  }, [leadId, round]);
  const again = () => setRound((value) => value + 1);
  return { detail, setDetail, failed, again };
}

export function LeadPanel({
  leadId,
  onClose,
}: {
  leadId: string;
  onClose: () => void;
}) {
  const leadLink = useLeadLink();
  const { detail, setDetail, failed, again } = useLead(leadId);

  const close = (
    <button
      data-sx-feature="chats_lead_close_the_lead"
      type="button"
      className={styles.panelClose}
      aria-label="Close the lead"
      title="Close"
      onClick={onClose}
    >
      <X size={18} aria-hidden="true" />
    </button>
  );

  if (!detail)
    return (
      <div className={styles.panel}>
        {close}
        {failed ? (
          <div className={styles.listEmpty}>
            <p className={styles.emptyTitle}>{failed}</p>
            <button
              data-sx-feature="chats_lead_try_again"
              type="button"
              className={styles.linkButton}
              onClick={again}
            >
              Try again
            </button>
          </div>
        ) : (
          <PanelSkeleton />
        )}
      </div>
    );

  const lead = detail.lead;
  const extra = detail.fields.filter(
    (field) => !["phone", "email", "name"].includes(field.label.toLowerCase()),
  );
  return (
    <div className={styles.panel}>
      {close}
      <div className={styles.panelBody}>
        <div className={styles.panelHead}>
          <Avatar name={lead.name} size={52} />
          <span>
            <strong>{lead.name}</strong>
            <span className={styles.panelBadges}>
              <Badge
                tone={
                  lead.stage === "won"
                    ? "good"
                    : lead.stage === "lost"
                      ? "bad"
                      : "accent"
                }
              >
                {lead.stage_label}
              </Badge>
              {lead.list ? <Badge>{lead.list.name}</Badge> : null}
              {lead.test_data ? <Badge>Test lead</Badge> : null}
            </span>
          </span>
        </div>

        {lead.list ? <AsksToBuy detail={detail} onMoved={again} /> : null}

        {detail.permit && noCallsTo(detail.permit.call.state) ? (
          <NoCalls permit={detail.permit} />
        ) : detail.phone ? (
          <Link
            data-sx-feature="chats_lead_call"
            className={styles.callAction}
            {...leadLink(lead.lead_id, true)}
            prefetch={false}
          >
            <Phone size={18} aria-hidden="true" />
            <span>
              <strong>Call</strong>
              <small>{displayPhone(detail.phone)}</small>
            </span>
          </Link>
        ) : (
          <p className={styles.panelQuiet}>
            No phone number yet. Ask for it in the chat, then add it on the
            lead.
          </p>
        )}

        <dl className={styles.facts}>
          {detail.phone ? (
            <Fact label="Phone">
              {noCallsTo(detail.permit?.call.state) ? (
                displayPhone(detail.phone)
              ) : (
                <a
                  data-sx-feature="chats_lead_phone_call"
                  href={`tel:${dialPhone(detail.phone)}`}
                >
                  {displayPhone(detail.phone)}
                </a>
              )}
            </Fact>
          ) : null}
          {detail.email ? (
            <Fact label="Email">
              <a
                data-sx-feature="chats_lead_email_open"
                href={`mailto:${detail.email}`}
              >
                {detail.email}
              </a>
            </Fact>
          ) : null}
          <Fact label="Came from">{sourceText(lead)}</Fact>
          <Fact label="With">
            <Owner detail={detail} onChanged={setDetail} />
          </Fact>
          {lead.next_action_at ? (
            <Fact label="Next call">{when(lead.next_action_at)}</Fact>
          ) : null}
          {extra.slice(0, 6).map((field) => (
            <Fact key={field.label} label={field.label}>
              {field.value}
            </Fact>
          ))}
        </dl>

        <Notes detail={detail} onChanged={setDetail} />

        <Link
          data-sx-feature="chats_lead_open_the_full_lead"
          className={styles.panelLink}
          {...leadLink(lead.lead_id)}
          prefetch={false}
        >
          <ExternalLink size={14} aria-hidden="true" />
          Open the full lead
        </Link>
      </div>
    </div>
  );
}

/**
 * On a phone: the same panel in the kit's sheet (design system v2), which
 * follows the finger and closes on a swipe down or a flick. Stays mounted so
 * it can slide away; the lead loads on first opening.
 */
export function LeadSheetDialog({
  leadId,
  open,
  onClose,
}: {
  leadId: string;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Sheet
      data-sx-feature="chats_lead_lead_sheet"
      open={open}
      onClose={onClose}
      title="Lead"
      hideTitle
      closeButton={false}
    >
      <LeadPanel leadId={leadId} onClose={onClose} />
    </Sheet>
  );
}
