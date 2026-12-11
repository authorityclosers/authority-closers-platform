"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect } from "react";

import { AcquisitionShell } from "../acquisition-shell";
import { useDesktopUi } from "../shell/calm/desktop-ui";
import { SignedOutWelcome } from "../shell/signed-out-welcome";
import { SkeletonRow } from "../ui/kit";
import { useWorkspaceAccess } from "../workspace-access";
import { MyWork } from "../leads/my-work";
import { TasksView } from "../leads/tasks-view";
import type { TaskListing } from "../leads/leads-client";

function TasksRoute() {
  const router = useRouter();
  const params = useSearchParams();
  const access = useWorkspaceAccess();
  const calm = useDesktopUi();
  const asked = params.get("view");
  const view: TaskListing | "work" =
    asked === "overdue" ||
    asked === "upcoming" ||
    asked === "done" ||
    asked === "work"
      ? asked
      : "today";

  useEffect(() => {
    if (calm) return;
    const legacy =
      view === "work"
        ? "/leads?tab=work"
        : `/leads?tab=tasks${view === "overdue" || view === "upcoming" ? `&tasks=${view}` : ""}`;
    const timer = window.requestAnimationFrame(() => router.replace(legacy));
    return () => window.cancelAnimationFrame(timer);
  }, [calm, router, view]);

  if (!calm) return null;
  const authenticated =
    access?.authenticated === true && access.status === "ready";
  const opening =
    !access || access.authenticated === null || access.status === "loading";
  const title =
    view === "work"
      ? "My work"
      : view === "today"
        ? "Today"
        : view === "done"
          ? "Done"
          : view === "upcoming"
            ? "Upcoming"
            : "Overdue";
  const openLead = (id: string) =>
    router.push(`/leads?lead=${encodeURIComponent(id)}&full=1`);

  return (
    <AcquisitionShell
      authenticated={authenticated}
      active="leads"
      calmPage={{ section: "Tasks", label: title }}
    >
      {opening ? (
        <SkeletonRow />
      ) : !authenticated ? (
        <SignedOutWelcome
          title="Sign in to see your tasks"
          text="Follow-ups, meetings and other work on your leads."
        />
      ) : view === "work" ? (
        <MyWork
          onOpen={openLead}
          onStart={() => router.push("/leads?view=to_call")}
        />
      ) : (
        <TasksView
          desktopView={view}
          onView={(next) =>
            router.replace(`/tasks?view=${next}`, { scroll: false })
          }
          me={access.context?.personId}
          onOpen={openLead}
        />
      )}
    </AcquisitionShell>
  );
}

export default function Page() {
  return (
    <Suspense>
      <TasksRoute />
    </Suspense>
  );
}
