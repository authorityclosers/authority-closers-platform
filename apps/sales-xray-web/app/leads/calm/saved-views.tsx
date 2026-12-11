"use client";

import { Ellipsis, ListFilter, Plus } from "lucide-react";
import { useEffect, useState } from "react";

import { ScreenLink } from "../../shell/screen-link";
import { Button } from "../../ui/kit";
import { Sheet } from "../../ui/sheet";
import {
  deleteServerView,
  editServerView,
  readServerViews,
  saveServerView,
  type LeadFilter,
  type ServerView,
} from "../leads-client";
import { failWords } from "../manage-bar";
import styles from "./saved-views.module.css";

export function savedViewHref(view: ServerView) {
  const filter = view.filter;
  if (filter.shelf) return `/leads/shelf?shelf=${filter.shelf}`;
  if (filter.older) return "/leads/older";
  const params = new URLSearchParams();
  const set = (key: string, value: string | number | null | undefined) => {
    if (value == null || value === "") return;
    params.set(key, String(value));
  };
  if (filter.test) {
    params.set("tab", "all");
    params.set("stage", "test");
  } else {
    set("stage", filter.stage);
  }
  set("who", filter.scope);
  set("seller", filter.owner);
  set("q", filter.search);
  set("view", filter.view ?? "all");
  for (const key of [
    "pipeline",
    "step",
    "side",
    "when",
    "source",
    "form",
    "page",
    "catalogue",
    "campaign",
    "ad_set",
    "ad",
    "import_batch",
    "due",
    "created",
    "contact",
    "attempts",
    "since",
    "until",
    "tag",
  ] as const)
    set(key, filter[key]);
  const sort = view.display.sort;
  const order = view.display.order;
  if (typeof sort === "string") set("sort", sort);
  if (order === "asc" || order === "desc") set("order", order);
  params.set("saved", view.view_id);
  return `/leads?${params}`;
}

export function ServerLeadViews({
  active,
  filter,
  display,
  canShare = false,
}: {
  active?: string | null;
  filter?: LeadFilter;
  display?: Record<string, unknown>;
  canShare?: boolean;
}) {
  const [views, setViews] = useState<ServerView[]>([]);
  const [revision, reload] = useState(0);
  const [editor, setEditor] = useState<ServerView | "new" | null>(null);
  const [name, setName] = useState("");
  const [visibility, setVisibility] = useState<ServerView["visibility"]>("me");
  const [applyCurrent, setApplyCurrent] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void readServerViews(true, controller.signal).then(
      (answer) => {
        if (!controller.signal.aborted) setViews(answer.views);
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [revision]);

  const open = (view: "new" | ServerView) => {
    setEditor(view);
    setName(view === "new" ? "" : view.name);
    setVisibility(view === "new" ? "me" : view.visibility);
    setApplyCurrent(false);
    setDeleting(false);
    setError(null);
  };

  const save = async () => {
    if (!editor || busy || (!deleting && !name.trim())) return;
    setBusy(true);
    try {
      if (editor === "new") {
        if (!filter) return;
        await saveServerView({ name, visibility, filter, display });
      } else if (deleting) {
        await deleteServerView(editor.view_id, editor.revision);
      } else {
        await editServerView(editor.view_id, {
          expected_revision: editor.revision,
          name,
          visibility,
          ...(applyCurrent ? { filter, display } : {}),
        });
      }
      setEditor(null);
      reload((value) => value + 1);
    } catch (reason) {
      setError(failWords(reason, "Couldn't save this change. Try again."));
    } finally {
      setBusy(false);
    }
  };

  if (!filter && !views.length) return null;
  return (
    <div className={styles.views} role="group" aria-label="Saved views">
      <div className={styles.title}>
        <span>Saved views</span>
        {filter ? (
          <button
            type="button"
            aria-label="Save this view"
            title="Save this view"
            onClick={() => open("new")}
          >
            <Plus size={14} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      {views.map((view) => (
        <div
          key={view.view_id}
          className={styles.item}
          data-current={active === view.view_id || undefined}
        >
          <ScreenLink
            href={savedViewHref(view)}
            prefetch={false}
            aria-current={active === view.view_id ? "page" : undefined}
          >
            <ListFilter size={15} aria-hidden="true" />
            <span>{view.name}</span>
            {view.count == null ? null : (
              <small>{view.count.toLocaleString("en-IN")}</small>
            )}
          </ScreenLink>
          {view.can_change ? (
            <button
              type="button"
              aria-label={`Edit ${view.name}`}
              onClick={() => open(view)}
            >
              <Ellipsis size={15} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      ))}
      {editor ? (
        <Sheet
          open
          title={
            deleting
              ? "Delete saved view?"
              : editor === "new"
                ? "Save this view"
                : "Edit saved view"
          }
          onClose={() => {
            if (!busy) setEditor(null);
          }}
          wide="center"
          footer={
            <div className={styles.actions}>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() =>
                  deleting ? setDeleting(false) : setEditor(null)
                }
              >
                Cancel
              </Button>
              {editor !== "new" && !deleting ? (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setDeleting(true)}
                >
                  Delete
                </Button>
              ) : null}
              <Button
                variant="primary"
                type="submit"
                form="desktop-saved-view"
                disabled={busy || (!deleting && !name.trim())}
              >
                {deleting ? "Delete view" : "Save view"}
              </Button>
            </div>
          }
        >
          <form
            id="desktop-saved-view"
            className={styles.form}
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            {deleting ? (
              <p>Remove {name} from Saved views?</p>
            ) : (
              <>
                <label>
                  Name
                  <input
                    maxLength={40}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    required
                  />
                </label>
                {canShare ? (
                  <label>
                    Who can see it
                    <select
                      value={visibility}
                      onChange={(event) =>
                        setVisibility(
                          event.target.value === "team" ? "team" : "me",
                        )
                      }
                    >
                      <option value="me">Only me</option>
                      <option value="team">The team</option>
                    </select>
                  </label>
                ) : null}
                {editor !== "new" && filter ? (
                  <label className={styles.useFilters}>
                    <input
                      type="checkbox"
                      checked={applyCurrent}
                      onChange={(event) =>
                        setApplyCurrent(event.target.checked)
                      }
                    />{" "}
                    Use the current filters
                  </label>
                ) : null}
              </>
            )}
            {error ? <p role="alert">{error}</p> : null}
          </form>
        </Sheet>
      ) : null}
    </div>
  );
}
