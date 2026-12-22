"use client";

/**
 * Home's one-time "Choose your face" (owner, 11 Dec 2026): see choose-face.ts.
 * One quiet line on Home, or a step of a new company's first steps: the sheet
 * opens from it and never by itself (22 Dec 2026: it covered Home before the
 * person had seen anything). The line waits for the day after Home first opened
 * here; the first steps have it from the start. It reuses Settings' character sheet with the
 * illustrated people only, and saves through the same choose-character path
 * (stored as the photo).
 */

import { ChevronRight, X } from "lucide-react";
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { notify } from "../notice-center";
import { CharacterSheet } from "../settings/character-sheet";
import { profileDetails } from "../settings/profile-details-client";
import {
  invalidateShellProfile,
  PROFILE_UPDATED_EVENT,
  useShellProfile,
} from "../shell/profile-store";
import { useWorkspaceAccess } from "../workspace-access";
import { peopleFaces, useCharacters, type Character } from "./characters";
import styles from "./choose-face-once.module.css";
import {
  forgetFaceLater,
  isFacePutOff,
  letHomeComeFirst,
  putFaceOff,
  reportsFaces,
  shouldAskForFace,
  subscribeFaceLater,
} from "./choose-face";

/** Whether this person has a face, the faces on offer, and the sheet to choose
 *  one: `sheet` is drawn once, wherever the ask is. */
export function useFaceAsk(): {
  /** Null until it is known, or with nothing to offer. */
  has: boolean | null;
  /** To ask now, on this device. */
  asks: boolean;
  faces: readonly Character[];
  choose: () => void;
  later: () => void;
  sheet: ReactNode;
} {
  const access = useWorkspaceAccess();
  const personId = access?.context?.personId ?? null;
  const signedIn = access?.authenticated === true && personId !== null;
  const profile = useShellProfile(signedIn);
  const details =
    profile && reportsFaces(profile) ? profileDetails(profile) : null;
  // The list is read only for someone who may be asked.
  const maybe = details !== null && !details.avatarUrl && !details.character;
  const faces = peopleFaces(useCharacters(maybe));
  // This device's "Later" (localStorage); the server's render never asks.
  const putOff = useSyncExternalStore(
    subscribeFaceLater,
    () => (personId ? isFacePutOff(personId) : true),
    () => true,
  );
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (maybe && personId) letHomeComeFirst(personId);
  }, [maybe, personId]);
  const later = () => {
    setOpen(false);
    if (personId) putFaceOff(personId);
  };
  return {
    has:
      done || (details !== null && !maybe) ? true : faces.length ? false : null,
    asks:
      !done &&
      !putOff &&
      shouldAskForFace({ details, faces, laterUntil: null, now: 0 }),
    faces,
    choose: () => setOpen(true),
    later,
    sheet: (
      <CharacterSheet
        open={open}
        current={null}
        replacesPhoto={false}
        title="Choose your face"
        description="It shows wherever your photo would."
        later={later}
        onClose={() => setOpen(false)}
        onChosen={() => {
          setOpen(false);
          setDone(true);
          if (personId) forgetFaceLater(personId);
          invalidateShellProfile();
          window.dispatchEvent(new Event(PROFILE_UPDATED_EVENT));
          notify({
            id: "profile-photo",
            tone: "success",
            title: "Face saved",
            message: "Change it any time in Settings → Profile.",
          });
        }}
      />
    ),
  };
}

/** The ask as one line among the rest of Home: three of the faces, a tap opens
 *  them all, and the cross puts it off on this device for 7 days. */
export function ChooseFaceLine() {
  const { asks, faces, choose, later, sheet } = useFaceAsk();
  return (
    <>
      {asks ? (
        <section
          className={styles.line}
          aria-label="Choose your face"
          data-quiet=""
        >
          <button
            data-sx-feature="home_choose_face_open"
            type="button"
            className={styles.open}
            aria-haspopup="dialog"
            onClick={choose}
          >
            <span className={styles.faces} aria-hidden="true">
              {faces.slice(0, 3).map((face) => (
                // eslint-disable-next-line @next/next/no-img-element -- Small, session-bound pictures, already sized.
                <img
                  key={face.key}
                  src={face.url}
                  alt=""
                  width={32}
                  height={32}
                />
              ))}
            </span>
            Choose your face
            <ChevronRight size={18} aria-hidden="true" />
          </button>
          <button
            data-sx-feature="home_choose_face_later"
            type="button"
            className={styles.later}
            aria-label="Later"
            onClick={later}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </section>
      ) : null}
      {sheet}
    </>
  );
}
