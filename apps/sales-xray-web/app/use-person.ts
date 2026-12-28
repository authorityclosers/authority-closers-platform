"use client";

import { useEffect, useState } from "react";

import { readAccountProfile } from "./account-profile-client";
import type { DoorPersonFacts } from "./door/door";

/** Who is signed in, for a page before the app; null until, or if, unknown. */
export function usePerson(): DoorPersonFacts | null {
  const [person, setPerson] = useState<DoorPersonFacts | null>(null);
  useEffect(() => {
    const read = new AbortController();
    readAccountProfile(read.signal).then(
      (profile) => {
        if (!read.signal.aborted)
          setPerson({
            name: profile.name,
            email: profile.email,
            photoUrl: profile.photo_url,
          });
      },
      () => {
        // The page still works; the face stays without a name.
      },
    );
    return () => read.abort();
  }, []);
  return person;
}
