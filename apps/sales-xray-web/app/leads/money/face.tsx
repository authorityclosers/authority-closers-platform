"use client";

/** A seller's face beside a line of text: their photo, else one letter. */

import { useMemberPhotos } from "../../people/member-photos";
import { Avatar } from "../../ui/kit";

export function Face({ id, name }: { id: string; name: string }) {
  const photos = useMemberPhotos();
  return <Avatar name={name} photoUrl={photos[id] ?? undefined} size={20} />;
}
