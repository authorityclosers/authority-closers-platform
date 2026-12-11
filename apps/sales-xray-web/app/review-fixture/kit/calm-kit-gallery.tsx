"use client";

import {
  Archive,
  AudioLines,
  Clock3,
  Inbox,
  Phone,
  UserRound,
} from "lucide-react";
import { useState } from "react";

import { ContextChip, Drawer, DrawerSection } from "../../ds/drawer";
import { ConfirmDialog, toastWithUndo } from "../../ds/page-actions";
import {
  CalmGrid,
  CalmPage,
  Card,
  ChipFilter,
  EmptyState,
  Facts,
  Notice,
  PageHeader,
  Quiet,
  RailLinks,
  SectionHeader,
  StartWith,
  StatTile,
  StatTiles,
  StripeList,
  StripeRow,
  ToneChip,
  type WorkTone,
} from "../../ds/page-kit";
import { countChanges, SaveBar } from "../../ds/save-bar";
import { useDesktopUi } from "../../shell/calm/desktop-ui";
import { Button, Field } from "../../ui/kit";
import { KitGallery } from "./kit-gallery";
import styles from "./calm-kit-gallery.module.css";

const CALLS = [
  {
    id: "discovery",
    title: "Discovery · Amit, Pixel Digital",
    owner: "Asha Menon",
    duration: "25:20",
    tone: "done",
    badge: "Report ready",
  },
  {
    id: "pune",
    title: "समीर जोशी · Pune follow-up",
    owner: "Rahul Verma",
    duration: "15:40",
    tone: "info",
    badge: "Analyzing",
  },
  {
    id: "pricing",
    title: "Pricing call · Rohan Mehta",
    owner: "Neha Kulkarni",
    duration: "30:35",
    tone: "problem",
    badge: "Needs review",
  },
] as const;
const FILTERS: { key: "all" | WorkTone; label: string }[] = [
  { key: "all", label: "All calls" },
  { key: "done", label: "Reports ready" },
  { key: "problem", label: "Needs review" },
  { key: "waiting", label: "Waiting" },
];

function CalmKitGallery() {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["key"]>("all");
  const [drawer, setDrawer] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [archived, setArchived] = useState(false);
  const [saved, setSaved] = useState({ title: CALLS[0].title as string });
  const [draft, setDraft] = useState(saved);
  const calls = CALLS.filter((call) => !archived || call.id !== "discovery");
  const filtered = calls.filter(
    (call) => filter === "all" || call.tone === filter,
  );
  const edit = () => {
    setDraft(saved);
    setDrawer(true);
  };
  const save = () => {
    const previous = saved;
    setSaved(draft);
    setDrawer(false);
    toastWithUndo({
      id: "kit-saved",
      title: "Call name saved",
      undo: () => setSaved(previous),
    });
  };
  const archive = () => {
    setConfirm(false);
    setArchived(true);
    toastWithUndo({
      id: "kit-archived",
      title: "Call archived",
      undo: () => setArchived(false),
    });
  };

  return (
    <main className={styles.gallery}>
      <CalmPage>
        <PageHeader
          eyebrow="Fictional team workspace"
          title="Today's calls"
          lede="Review call reports and decide what to follow up."
          primary={{ label: "Edit call", onClick: edit }}
          stats={
            <StatTiles count={3}>
              <StatTile
                label="Team calls"
                value={14}
                href="/review-fixture/calls"
              />
              <StatTile label="Reports ready" value={12} tone="done" />
              <StatTile label="Needs review" value={1} tone="waiting" />
            </StatTiles>
          }
        />
        <ChipFilter
          label="Call status"
          current={filter}
          items={FILTERS.map(({ key, label }) => ({
            key,
            label,
            tone: key === "all" ? undefined : key,
            onClick: () => setFilter(key),
            count:
              key === "all"
                ? calls.length
                : calls.filter((call) => call.tone === key).length,
          }))}
        />
        <CalmGrid
          railLabel="About the team's calls"
          rail={
            <>
              <Card label="Team status">
                <SectionHeader icon={Phone} title="Team status" />
                <Facts
                  items={[
                    ["Active callers", "3"],
                    [
                      "Reporting",
                      <ToneChip key="reporting-status" tone="done">
                        On
                      </ToneChip>,
                    ],
                    ["Today’s minutes", "72 min"],
                  ]}
                />
                <RailLinks
                  links={[
                    { href: "/review-fixture/calls", label: "View Calls" },
                    {
                      href: "/review-fixture/settings",
                      label: "Call settings",
                    },
                  ]}
                />
              </Card>
              <Notice title="Review queue" tone="waiting">
                One call needs a check before the team can share its report.
              </Notice>
              <Card label="Statuses">
                <SectionHeader title="Statuses" />
                <div className={styles.tones}>
                  <ToneChip tone="done">Report ready</ToneChip>
                  <ToneChip tone="info">Analyzing</ToneChip>
                  <ToneChip tone="action">Follow up</ToneChip>
                  <ToneChip tone="waiting">Waiting</ToneChip>
                  <ToneChip tone="problem">Needs review</ToneChip>
                </div>
              </Card>
            </>
          }
        >
          <StartWith
            icon={Clock3}
            picks={[
              {
                key: "review",
                title: "Review the pricing call",
                detail: "Check the recording and report before sharing.",
                tone: "problem",
                onClick: () => setFilter("problem"),
              },
              {
                key: "edit",
                title: "Name the discovery call",
                detail: "Give the team a clear way to find it later.",
                tone: "action",
                onClick: edit,
              },
            ]}
          />
          <Card label="Recent calls">
            <SectionHeader
              icon={AudioLines}
              title="Recent calls"
              note={filtered.length}
            />
            {filtered.length ? (
              <StripeList label="Matching calls">
                {filtered.map((call) => (
                  <StripeRow
                    key={call.id}
                    title={call.id === "discovery" ? saved.title : call.title}
                    text={call.owner}
                    icon={Phone}
                    end={call.duration}
                    tone={call.tone}
                    badge={{ label: call.badge, tone: call.tone }}
                    onClick={call.id === "discovery" ? edit : undefined}
                  />
                ))}
              </StripeList>
            ) : (
              <EmptyState
                icon={Inbox}
                title="No matching calls"
                text="Choose another status to see more calls."
                action={{
                  label: "Show all calls",
                  onClick: () => setFilter("all"),
                }}
              />
            )}
            {!archived ? (
              <Button
                variant="ghost"
                className={styles.archive}
                onClick={() => setConfirm(true)}
              >
                <Archive size={16} aria-hidden="true" /> Archive discovery call
              </Button>
            ) : null}
          </Card>
          <Quiet>Fictional calls for desktop design review.</Quiet>
        </CalmGrid>
      </CalmPage>
      <Drawer
        open={drawer}
        onClose={() => setDrawer(false)}
        title="Edit discovery call"
        icon={<AudioLines size={22} aria-hidden="true" />}
        context={
          <ContextChip icon={<UserRound size={14} aria-hidden="true" />}>
            Asha Menon
          </ContextChip>
        }
        help="Use a name the team will recognize in Calls."
        footer={
          <SaveBar
            changes={countChanges(saved, draft)}
            blocked={draft.title.trim() ? undefined : "Enter a call name."}
            onDiscard={() => setDraft(saved)}
            onSave={save}
          />
        }
      >
        <DrawerSection
          title="Call details"
          help="The name appears in the call list and its report."
        >
          <Field label="Call name">
            <input
              value={draft.title}
              onChange={(event) => setDraft({ title: event.target.value })}
            />
          </Field>
        </DrawerSection>
        <DrawerSection title="Report">
          <ToneChip tone="done">Report ready</ToneChip>
        </DrawerSection>
      </Drawer>
      <ConfirmDialog
        open={confirm}
        title="Archive discovery call?"
        message="The call will move out of Recent calls. You can undo this after archiving."
        confirmLabel="Archive call"
        onConfirm={archive}
        onClose={() => setConfirm(false)}
      />
    </main>
  );
}

export function KitGalleryBranch() {
  const desktopNew = useDesktopUi();
  return desktopNew ? <CalmKitGallery /> : <KitGallery />;
}
