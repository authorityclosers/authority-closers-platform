"use client";

/**
 * Home's one-time "Choose your face" (owner, 11 Dec 2026): see choose-face.ts.
 * It reuses Settings' character sheet with the illustrated people only, and
 * saves through the same choose-character path (stored as the photo).
 */

import { useState, useSyncExternalStore } from "react";

import { notify } from "../notice-center";
import { CharacterSheet } from "../settings/character-sheet";
import { profileDetails } from "../settings/profile-details-client";
import {
  invalidateShellProfile,
  PROFILE_UPDATED_EVENT,
  useShellProfile,
} from "../shell/profile-store";
import { useWorkspaceAccess } from "../workspace-access";
import { peopleFaces, useCharacters } from "./characters";
import {
  forgetFaceLater,
  isFacePutOff,
  putFaceOff,
  reportsFaces,
  shouldAskForFace,
  subscribeFaceLater,
} from "./choose-face";

export function ChooseFaceOnce({ ready = true }: { ready?: boolean }) {
  const access = useWorkspaceAccess();
  const personId = access?.context?.personId ?? null;
  const signedIn = access?.authenticated === true && personId !== null;
  const profile = useShellProfile(signedIn);
  const details =
    profile && reportsFaces(profile) ? profileDetails(profile) : null;
  // The list is read only for someone who may be asked.
  const maybe =
    ready && details !== null && !details.avatarUrl && !details.character;
  const faces = peopleFaces(useCharacters(maybe));
  // This device's "Later" (localStorage); the server's render never asks.
  const putOff = useSyncExternalStore(
    subscribeFaceLater,
    () => (personId ? isFacePutOff(personId) : true),
    () => true,
  );
  const [done, setDone] = useState(false);

  const open =
    ready &&
    !done &&
    !putOff &&
    shouldAskForFace({ details, faces, laterUntil: null, now: 0 });

  const later = () => {
    if (personId) putFaceOff(personId);
    setDone(true);
  };

  return (
    <CharacterSheet
      open={open}
      current={null}
      replacesPhoto={false}
      title="Choose your face"
      description="Pick the one most like you. It shows wherever your photo would."
      later={later}
      onClose={later}
      onChosen={() => {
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
  );
}
