"use client";

/**
 * A new chat (24 Dec 2026): find a lead by name or number and write to them
 * first. It lists only the leads this person may write to, and opening a chat
 * sends nothing: the chat itself knows whether they agreed and which template
 * may go.
 */

import { Search } from "lucide-react";
import { useEffect, useState } from "react";

import { displayName } from "../display-name";
import { LeadsError, readLeads, type LeadRow } from "../leads/leads-client";
import { Skeleton } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import { ChatAvatar } from "./channel-mark";
import styles from "./new-chat.module.css";

const TYPING_MS = 250;

export function NewChat({
  open,
  manages,
  onClose,
  onPick,
}: {
  open: boolean;
  /** Owners and admins find the team's leads. */
  manages: boolean;
  onClose: () => void;
  onPick: (leadId: string, name: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [found, setFound] = useState<{
    leads: LeadRow[];
    error: string | null;
  } | null>(null);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const typing = window.setTimeout(
      () => {
        readLeads(
          { scope: manages ? "team" : "mine", search },
          controller.signal,
        ).then(
          ({ leads }) => setFound({ leads: leads.slice(0, 30), error: null }),
          (reason: unknown) => {
            if (controller.signal.aborted) return;
            setFound({
              leads: [],
              error:
                reason instanceof LeadsError && reason.status
                  ? reason.message
                  : "Your leads didn't load. Try again.",
            });
          },
        );
      },
      search ? TYPING_MS : 0,
    );
    return () => {
      window.clearTimeout(typing);
      controller.abort();
    };
  }, [open, manages, search]);
  return (
    <Sheet wide="center" open={open} onClose={onClose} title="New chat">
      <div className={styles.body}>
        <label className={styles.search}>
          <Search size={18} strokeWidth={2} aria-hidden="true" />
          <input
            data-sx-feature="chats_new_search"
            data-sx-search=""
            data-sx-results={search.trim() ? found?.leads.length : undefined}
            type="search"
            enterKeyHint="search"
            value={search}
            placeholder="Name or number"
            aria-label="Find a lead by name or number"
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        {found === null ? (
          <div className={styles.list} aria-busy="true">
            {[0, 1, 2, 3].map((row) => (
              <Skeleton key={row} width="100%" height={56} />
            ))}
          </div>
        ) : found.leads.length ? (
          <ul className={styles.list} aria-label="Leads">
            {found.leads.map((lead) => {
              const name = displayName(lead.name || lead.phone || "Lead");
              return (
                <li key={lead.lead_id}>
                  <button
                    data-sx-feature="chats_new_pick"
                    type="button"
                    onClick={() => onPick(lead.lead_id, name)}
                  >
                    <ChatAvatar name={name} channel="whatsapp" size={40} />
                    <span>
                      <strong>{name}</strong>
                      <small>
                        {lead.phone ??
                          (lead.phone_last4
                            ? `Ends in ${lead.phone_last4}`
                            : "")}
                      </small>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className={styles.none} role="status">
            {found.error ??
              (search.trim()
                ? "No lead by that name or number."
                : "No leads yet.")}
          </p>
        )}
      </div>
    </Sheet>
  );
}
