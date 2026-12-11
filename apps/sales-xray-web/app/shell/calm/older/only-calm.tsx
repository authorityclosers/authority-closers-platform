"use client";

import { useRouter } from "next/navigation";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";

const subscribe = () => () => undefined;

export function OnlyCalm({
  back,
  children,
  calm,
}: {
  back: string;
  children: ReactNode;
  calm: boolean;
}) {
  const ready = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  const router = useRouter();
  useEffect(() => {
    if (ready && !calm) router.replace(back);
  }, [back, calm, ready, router]);
  return calm ? children : null;
}
