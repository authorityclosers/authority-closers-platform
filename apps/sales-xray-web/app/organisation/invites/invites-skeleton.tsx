"use client";

import { useSyncExternalStore } from "react";

import { Door, PLOT } from "../../door/door";

const nothing = () => () => {};
const fromTheMenu = () =>
  !new URLSearchParams(window.location.search).has("invite_id");

/** The page before its invitation is read. A link from an email has no bars. */
export function InvitesSkeleton({ inside }: { inside?: boolean }) {
  const menu = useSyncExternalStore(nothing, fromTheMenu, () => false);
  return (
    <Door
      screen="invited"
      inside={inside ?? menu}
      picture={PLOT}
      title=""
      waiting
    />
  );
}
