"use client";

/** The things it may send, as pictures: ready in colour, missing with a plus. */
import { Plus } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import Link from "next/link";

import { checked, DOCUMENT_TYPES, PHOTO_TYPES } from "../../chats/attach-sheet";
import { saveThing } from "../../chats/things-client";
import { SHELF_HREF } from "../../chats/things-sheet";
import { addMedia } from "../../leads/wa-templates/client";
import { oneGreen } from "../../ui/one/one";
import { Sheet } from "../../ui/sheet";
import flow from "../../welcome/company/company-flow.module.css";
import {
  Heading,
  once,
  Turning,
  type Head,
} from "../../welcome/company/company-screens";
import type { ThingId, TrainingThing, TrainingView } from "../client";
import styles from "../training.module.css";

export const THING_IDS: readonly ThingId[] = [
  "price_list",
  "brochure",
  "picture",
  "video",
  "website",
  "hours",
  "place",
  "instagram",
  "reviews",
];
const TAKES: Readonly<Record<string, string>> = {
  picture: "image/jpeg,image/png",
  video: "video/mp4,video/3gpp",
};
const FILES = `${PHOTO_TYPES.split(",video")[0]},${DOCUMENT_TYPES.replace(",audio/*", "")}`;

export const thingPicture = (id: string) => `/ai-training/${id}.webp`;

export function ThingsScreen({
  view,
  word,
  busy,
  onCard,
  onSaved,
  onRefused,
  onNext,
  ...head
}: Head & {
  view: TrainingView;
  /** What the button says. */
  word: string;
  busy: boolean;
  /** Hours and place have cards of their own. */
  onCard: (place: "hours" | "place") => void;
  /** Something is ready now: the desk is read again. */
  onSaved: (id: string) => Promise<unknown>;
  onRefused: (error: unknown) => void;
  onNext: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const wanted = useRef<TrainingThing | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [asking, setAsking] = useState<TrainingThing | null>(null);
  const [link, setLink] = useState("");
  const things = THING_IDS.flatMap(
    (id) => view.things.find((thing) => thing.id === id) ?? [],
  );
  const still = busy || adding !== null;

  async function keep(id: string, act: () => Promise<unknown>) {
    setAdding(id);
    try {
      await act();
      await onSaved(id);
      setAsking(null);
    } catch (error) {
      onRefused(error);
    }
    setAdding(null);
  }
  function open(thing: TrainingThing) {
    if (thing.id === "hours" || thing.id === "place") return onCard(thing.id);
    if (thing.kind === "file") {
      wanted.current = thing;
      if (input.current) {
        input.current.accept = TAKES[thing.id] ?? FILES;
        input.current.click();
      }
      return;
    }
    setLink(
      typeof thing.found?.value === "string"
        ? thing.found.value.replace(/^https?:\/\/(www\.)?/i, "")
        : "",
    );
    setAsking(thing);
  }
  const send = (event: FormEvent) => {
    event.preventDefault();
    const address = link.trim();
    if (!asking || !address || still) return;
    void keep(asking.id, () =>
      saveThing(asking.id, {
        link: /^https?:\/\//i.test(address) ? address : `https://${address}`,
      }),
    );
  };
  return (
    <>
      <Heading {...head}>What may it send?</Heading>
      <ul className={styles.things}>
        {things.map((thing) => (
          <li key={thing.id}>
            <button
              data-sx-feature="ai_training_thing"
              type="button"
              data-ready={thing.ready || undefined}
              aria-busy={adding === thing.id || undefined}
              aria-label={`${thing.ready ? "Change" : "Add"} ${thing.name}`}
              disabled={still}
              onClick={(event) => once(() => open(thing))(event)}
            >
              {/* Drawn by us at this size: nothing to optimise. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={thingPicture(thing.id)} alt="" width={86} height={74} />
              <span>{thing.name}</span>
              {thing.byPerson && thing.ready ? (
                <small>A person sends it</small>
              ) : null}
              {adding === thing.id ? (
                <em>
                  <Turning />
                </em>
              ) : thing.ready ? null : (
                <em data-add="">
                  <Plus size={16} strokeWidth={3} aria-hidden="true" />
                </em>
              )}
            </button>
          </li>
        ))}
      </ul>
      <input
        ref={input}
        hidden
        type="file"
        data-shows-file=""
        aria-label="Choose a file"
        onChange={(event) => {
          const file = event.target.files?.[0];
          const thing = wanted.current;
          event.target.value = "";
          if (!file || !thing) return;
          void checked(file).then(
            (fits) =>
              fits &&
              keep(thing.id, async () =>
                saveThing(thing.id, { mediaId: (await addMedia(fits)).id }),
              ),
          );
        }}
      />
      <button
        data-sx-feature="ai_training_things_next"
        type="button"
        className={`${flow.primary} ${styles.last}`}
        disabled={still}
        onClick={once(onNext)}
      >
        {word}
      </button>
      <Link
        data-sx-feature="ai_training_more_things"
        className={`${styles.plain} ${styles.middle}`}
        href={SHELF_HREF}
      >
        More things
      </Link>
      <Sheet
        data-sx-feature="ai_training_thing_sheet"
        open={asking !== null}
        onClose={() => setAsking(null)}
        title={asking?.name ?? ""}
        wide="center"
        {...oneGreen()}
      >
        <div className={`${flow.page} ${styles.page} ${styles.sheet}`}>
          <form className={flow.form} onSubmit={send} noValidate>
            <input
              data-sx-feature="ai_training_thing_link"
              type="url"
              inputMode="url"
              autoCapitalize="none"
              autoComplete="url"
              enterKeyHint="done"
              className={`${flow.field} ${styles.field}`}
              value={link}
              aria-label="Link"
              placeholder="Paste the link"
              onChange={(event) => setLink(event.target.value)}
            />
            <button
              data-sx-feature="ai_training_thing_save"
              data-sx-kind="submit"
              type="submit"
              className={flow.primary}
              disabled={still || !link.trim()}
            >
              {adding ? <Turning /> : null}
              Keep it
            </button>
          </form>
        </div>
      </Sheet>
    </>
  );
}
