"use client";

/**
 * Everyone's photo in the organisation, by person id, for the lists that name
 * people. The last answer shows at once; it is read again when a page with
 * faces opens, once for all of that page's faces.
 */
import { useEffect, useState } from "react";

import { identityOf } from "../calls-cache";
import { Initials } from "../organisation/family";
import { readMemberPhotos } from "../organisation/organisation-api";
import { keepData, useKept } from "../shell/kept-data";
import { useWorkspaceAccess } from "../workspace-access";

export type MemberPhotos = Readonly<Record<string, string>>;

const KEPT = "people:photos";
const SAME_PAGE_MS = 60_000;
const NONE: MemberPhotos = {};

let asked: { who: string; at: number; photos: Promise<MemberPhotos> } | null =
  null;

function ask(who: string): Promise<MemberPhotos> {
  if (asked?.who !== who || Date.now() - asked.at > SAME_PAGE_MS) {
    const photos = readMemberPhotos().then((read) => {
      if (Object.keys(read).length) keepData(who, KEPT, read);
      return read;
    });
    asked = { who, at: Date.now(), photos };
  }
  return asked.photos;
}

/** Tests only: the next page asks again. */
export function forgetMemberPhotosForTests() {
  asked = null;
}

export function useMemberPhotos(): MemberPhotos {
  const who = identityOf(useWorkspaceAccess()?.context);
  const kept = useKept<MemberPhotos>(who, KEPT);
  const [read, setRead] = useState<{
    who: string;
    photos: MemberPhotos;
  } | null>(null);
  useEffect(() => {
    if (!who) return;
    let gone = false;
    void ask(who).then((photos) => {
      if (!gone && Object.keys(photos).length) setRead({ who, photos });
    });
    return () => {
      gone = true;
    };
  }, [who]);
  return (read?.who === who ? read?.photos : null) ?? kept ?? NONE;
}

/** One person's face in a list, as the Team page draws it: their photo, else
 *  their initials in their own colour. The name beside it is read out. */
export function MemberFace({
  id,
  name,
  size = 36,
}: {
  id: string;
  name: string;
  size?: number;
}) {
  const photos = useMemberPhotos();
  return (
    <Initials id={id} name={name} photo={photos[id] ?? null} size={size} />
  );
}
