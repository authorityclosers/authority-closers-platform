"use client";

/**
 * A Settings screen by its address, drawn from code already on the phone, so a
 * tap never waits for the router (settings-stack.tsx). The sections' code
 * loads once the first screen has settled, or as a finger lands on a row.
 */
import { useEffect, useSyncExternalStore, type ReactNode } from "react";

import { PhoneRowsGhost } from "./phone-rows";
import { SettingsGroupView, SettingsHub } from "./settings-hub";
import {
  groupBySlug,
  isSettingsSection,
  type SettingsSectionId,
} from "./settings-sections";
import { subScreenAt } from "./settings-subscreens";

type DrawSection = (id: SettingsSectionId, screen?: string) => ReactNode;

let draw: DrawSection | null = null;
let asked: Promise<void> | null = null;
const waiting = new Set<() => void>();

/** The code behind every section, loaded once; a failed load may be asked again. */
export function loadSections(): Promise<void> {
  asked ??= import("./sections").then(
    (module) => {
      draw = (id, screen) => (
        <module.SettingsSectionView id={id} screen={screen} />
      );
      waiting.forEach((tell) => tell());
    },
    () => {
      asked = null;
    },
  );
  return asked;
}

function useDrawSection(): DrawSection | null {
  return useSyncExternalStore(
    (tell) => {
      waiting.add(tell);
      return () => waiting.delete(tell);
    },
    () => draw,
    () => null,
  );
}

/** The address has a screen here: a section, a screen in it, a group's list. */
export function hasScreen(path: string): boolean {
  const [, root, id, slug, more] = path.split("/");
  if (root !== "settings") return false;
  if (id === "group") return more === undefined && groupBySlug(slug) !== null;
  return slug === undefined
    ? isSettingsSection(id)
    : subScreenAt(path) !== null;
}

export function SettingsScreen({ path }: { path: string }) {
  const drawSection = useDrawSection();
  const [, , id, ...steps] = path.split("/");
  const slug = steps.join("/") || undefined;
  const wants = isSettingsSection(id) && !drawSection;
  useEffect(() => {
    if (wants) void loadSections();
  }, [wants]);
  if (!id) return <SettingsHub />;
  if (id === "group") {
    const group = groupBySlug(slug);
    return group ? <SettingsGroupView group={group} /> : null;
  }
  if (!isSettingsSection(id)) return null;
  return drawSection ? (
    drawSection(id, slug)
  ) : (
    <PhoneRowsGhost rows={[4, 3]} label="Loading settings" />
  );
}
