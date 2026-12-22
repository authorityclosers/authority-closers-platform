"use client";

/**
 * The + beside the reply box, as WhatsApp has it (owner, live bench, 18 Dec
 * 2026: "send whatever we want from here, exactly like WhatsApp"): a photo
 * from the phone, the camera, a document, an approved template, and the
 * workspace's own files (price list, brochure) one tap away. Files show only
 * where the server takes them (`can`); without that it is the templates.
 */

import {
  Camera,
  ChevronLeft,
  FileText,
  Image as ImageIcon,
  LayoutTemplate,
  Video,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ChangeEvent } from "react";

import { notify } from "../notice-center";
import { Skeleton } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import styles from "./attach-sheet.module.css";
import {
  fileSize,
  readWaFiles,
  tooBig,
  type ChatDetail,
  type WaFile,
} from "./chats-client";
import { TemplateComposer } from "./template-composer";

/** What WhatsApp takes from here, and the most each may weigh. */
export const PHOTO_TYPES = "image/jpeg,image/png,video/mp4,video/3gpp";
export const DOCUMENT_TYPES =
  ".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,audio/*";

const FILE_ICONS: Record<string, LucideIcon> = {
  image: ImageIcon,
  video: Video,
};

const WAYS = [
  { key: "photos", label: "Photos", Icon: ImageIcon, tone: "violet" },
  { key: "camera", label: "Camera", Icon: Camera, tone: "rose" },
  { key: "document", label: "Document", Icon: FileText, tone: "sky" },
  { key: "template", label: "Template", Icon: LayoutTemplate, tone: "emerald" },
] as const;

export type Picked =
  | {
      file: File;
      /** Recorded here: it goes as a voice note, not as a sound file. */
      voice?: boolean;
    }
  | { saved: WaFile };

export function AttachSheet({
  open,
  onClose,
  detail,
  leadId,
  leadName,
  onPick,
  onSent,
}: {
  open: boolean;
  onClose: () => void;
  detail: ChatDetail;
  leadId: string;
  leadName?: string | null;
  /** A file was chosen: it waits over the reply box until Send. */
  onPick: (picked: Picked) => void;
  onSent: (next: ChatDetail) => void;
}) {
  const takesFiles = Boolean(detail.can?.includes("files"));
  const [picking, setTemplates] = useState(false);
  const templates = picking || !takesFiles;
  const [files, setFiles] = useState<WaFile[] | null>(null);
  const photo = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const paper = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open || !takesFiles) return;
    const controller = new AbortController();
    readWaFiles(controller.signal).then(setFiles, () => {
      if (!controller.signal.aborted) setFiles([]);
    });
    return () => controller.abort();
  }, [open, takesFiles]);

  const take = (way: (typeof WAYS)[number]["key"]) => {
    if (way === "template") setTemplates(true);
    else if (way === "photos") photo.current?.click();
    else if (way === "camera") camera.current?.click();
    else paper.current?.click();
  };
  const close = () => {
    onClose();
    setTemplates(false);
  };
  const chosen = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    close();
    const why = tooBig(file);
    if (why)
      notify({
        id: "chats-send",
        tone: "error",
        title: "Too big to send",
        message: why,
      });
    else onPick({ file });
  };
  return (
    <Sheet
      open={open}
      onClose={close}
      title={templates ? "Send a template" : "Send"}
      hideTitle={!templates}
      closeButton={false}
    >
      {takesFiles ? (
        <>
          <input
            ref={photo}
            hidden
            type="file"
            accept={PHOTO_TYPES}
            aria-label="Choose a photo or video"
            onChange={chosen}
          />
          <input
            ref={camera}
            hidden
            type="file"
            accept="image/jpeg,image/png"
            capture="environment"
            aria-label="Take a photo"
            onChange={chosen}
          />
          <input
            ref={paper}
            hidden
            type="file"
            accept={DOCUMENT_TYPES}
            aria-label="Choose a document"
            onChange={chosen}
          />
        </>
      ) : null}
      {templates ? (
        <div className={styles.templates}>
          {takesFiles ? (
            <button
              data-sx-feature="chats_attach_back"
              type="button"
              className={styles.back}
              onClick={() => setTemplates(false)}
            >
              <ChevronLeft size={20} aria-hidden="true" />
              Back
            </button>
          ) : null}
          <TemplateComposer
            detail={detail}
            leadId={leadId}
            leadName={leadName}
            onSent={(next) => {
              close();
              onSent(next);
            }}
          />
        </div>
      ) : (
        <div className={styles.body}>
          <div className={styles.ways}>
            {WAYS.map(({ key, label, Icon, tone }) => (
              <button
                key={key}
                data-sx-feature={`chats_attach_${key}`}
                data-tone={tone}
                type="button"
                onClick={() => take(key)}
              >
                <span>
                  <Icon size={26} strokeWidth={1.9} aria-hidden="true" />
                </span>
                {label}
              </button>
            ))}
          </div>
          {files === null ? (
            <div className={styles.files} aria-busy="true">
              <Skeleton width="100%" height={52} />
            </div>
          ) : files.length ? (
            <ul className={styles.files} aria-label="Your team's files">
              {files.map((file) => {
                const Icon = FILE_ICONS[file.kind] ?? FileText;
                return (
                  <li key={file.id}>
                    <button
                      data-sx-feature="chats_attach"
                      data-sx-value="saved"
                      type="button"
                      onClick={() => {
                        close();
                        onPick({ saved: file });
                      }}
                    >
                      <Icon size={22} strokeWidth={1.9} aria-hidden="true" />
                      <span>{file.label}</span>
                      <small>{fileSize(file.sizeBytes)}</small>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      )}
    </Sheet>
  );
}
