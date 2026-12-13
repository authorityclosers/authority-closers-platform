"use client";

import { Avatar } from "../ui/kit";

/**
 * A person's avatar: their photo (an upload, Google's, or the face they chose),
 * else their initials. No face is given as a default (owner, 12 Dec 2026: the
 * animals out; a face is only ever the person's own pick).
 */
export function PersonAvatar({
  name,
  photoUrl = null,
  size = 24,
}: {
  /** Kept for callers; a face is never picked from it. */
  personId: string | null;
  name: string;
  photoUrl?: string | null;
  size?: number;
}) {
  // A new picture gets a new avatar, so one that failed doesn't hide the next.
  return (
    <Avatar key={photoUrl ?? ""} name={name} photoUrl={photoUrl} size={size} />
  );
}
