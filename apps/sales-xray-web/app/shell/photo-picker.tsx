"use client";

/**
 * Your photo, changed right where you tapped it (owner, 18 Dec 2026): upload
 * one, take one, choose a face, or remove the one there. A small card its
 * parent places (the parent is positioned); a tap outside or Escape closes it,
 * and so does a choice: the new photo shows on the parent while it is saved.
 * It saves the way Settings, Profile does, with the same crop and checks.
 */
import { Camera, ImageUp, Smile, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { AccountProfileRecord } from "../account-profile-client";
import { notify } from "../notice-center";
import { useCharacters } from "../people/characters";
import { CharacterSheet } from "../settings/character-sheet";
import {
  profileDetails,
  ProfileDetailsError,
  removeProfilePhoto,
  squarePhoto,
  uploadProfilePhoto,
} from "../settings/profile-details-client";
import styles from "./photo-picker.module.css";
import { invalidateShellProfile, PROFILE_UPDATED_EVENT } from "./profile-store";

export function PhotoPicker({
  open,
  onClose,
  profile,
  onPreview,
  onSaved,
  className,
}: {
  open: boolean;
  onClose: () => void;
  /** The account profile on screen; null while it loads. */
  profile: AccountProfileRecord | null;
  /** The photo just chosen, to show at once; null goes back to the saved one. */
  onPreview?: (url: string | null) => void;
  /** After the photo changed; the shell already reads the profile again. */
  onSaved?: () => void;
  /** Where the parent puts the card. */
  className?: string;
}) {
  const card = useRef<HTMLDivElement>(null);
  const library = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const characters = useCharacters(open);
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const details = profile ? profileDetails(profile) : null;

  useEffect(() => {
    if (!open) return;
    const before = document.activeElement;
    card.current?.querySelector("button")?.focus({ preventScroll: true });
    // The tap that closes it does nothing else, and Escape leaves the sheet
    // under it open.
    const outside = (event: MouseEvent) => {
      if (card.current?.contains(event.target as Node)) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("click", outside, true);
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("click", outside, true);
      window.removeEventListener("keydown", escape, true);
      if (before instanceof HTMLElement) before.focus({ preventScroll: true });
    };
  }, [open, onClose]);

  const done = (title: string) => {
    invalidateShellProfile();
    window.dispatchEvent(new Event(PROFILE_UPDATED_EVENT));
    onSaved?.();
    notify({ id: "profile-photo", tone: "success", title });
  };
  const run = async (save: () => Promise<void>, good: string, bad: string) => {
    if (busy) return;
    setBusy(true);
    onClose();
    try {
      await save();
      done(good);
    } catch (error) {
      onPreview?.(null);
      const status = error instanceof ProfileDetailsError ? error.status : -1;
      notify({
        id: "profile-photo",
        tone: "error",
        title: bad,
        message:
          status === 0
            ? "This photo could not be read. Choose a JPEG, PNG or WebP photo."
            : status === 401
              ? "Your session ended. Sign in again to save."
              : status === 413
                ? "Choose a photo up to 2 MB."
                : status === 422 && error instanceof Error && error.message
                  ? error.message
                  : "Try again in a moment.",
      });
    } finally {
      setBusy(false);
    }
  };
  const upload = (file: File | undefined) => {
    if (!file) return;
    void run(
      async () => {
        const photo = await squarePhoto(file).catch(() => {
          throw new ProfileDetailsError(0, "unreadable");
        });
        onPreview?.(URL.createObjectURL(photo));
        await uploadProfilePhoto(photo);
      },
      "Photo saved",
      "Photo not saved",
    );
  };

  return (
    <>
      {open ? (
        <div
          ref={card}
          className={[styles.card, className].filter(Boolean).join(" ")}
          role="dialog"
          aria-label="Change your photo"
          aria-busy={busy || undefined}
        >
          <button
            type="button"
            data-sx-feature="shell_photo_picker_upload"
            disabled={busy}
            onClick={() => library.current?.click()}
          >
            <ImageUp size={22} aria-hidden="true" />
            Upload photo
          </button>
          <button
            type="button"
            data-sx-feature="shell_photo_picker_take"
            disabled={busy}
            onClick={() => camera.current?.click()}
          >
            <Camera size={22} aria-hidden="true" />
            Take photo
          </button>
          {characters.length ? (
            <button
              type="button"
              data-sx-feature="shell_photo_picker_choose_a_face"
              disabled={busy}
              onClick={() => {
                onClose();
                setChoosing(true);
              }}
            >
              <Smile size={22} aria-hidden="true" />
              Choose a face
            </button>
          ) : null}
          {details?.ownPhoto ? (
            <button
              type="button"
              data-danger=""
              data-sx-feature="shell_photo_picker_remove"
              disabled={busy}
              onClick={() =>
                void run(
                  async () => {
                    await removeProfilePhoto();
                    onPreview?.(null);
                  },
                  "Photo removed",
                  "Photo not removed",
                )
              }
            >
              <Trash2 size={22} aria-hidden="true" />
              Remove
            </button>
          ) : null}
          {(["library", "camera"] as const).map((from) => (
            <input
              key={from}
              ref={from === "camera" ? camera : library}
              className={styles.file}
              type="file"
              accept="image/*"
              capture={from === "camera" ? "user" : undefined}
              aria-label={from === "camera" ? "Take a photo" : "Choose a photo"}
              data-sx-feature={`shell_photo_picker_${from}_file`}
              tabIndex={-1}
              onChange={(event) => {
                const picked = event.target.files?.[0];
                event.target.value = "";
                upload(picked);
              }}
            />
          ))}
        </div>
      ) : null}
      <CharacterSheet
        open={choosing}
        current={details?.character ?? null}
        replacesPhoto={Boolean(
          details?.avatarUrl && details.character === null,
        )}
        onClose={() => setChoosing(false)}
        onChosen={(character) => {
          setChoosing(false);
          onPreview?.(character.url);
          done("Face saved");
        }}
      />
    </>
  );
}
