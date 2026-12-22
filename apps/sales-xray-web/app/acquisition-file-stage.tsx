"use client";

import { Plus, X } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type ReactNode,
} from "react";

import { CALL_WAVE_TRANSITION, withWaveMorph } from "./analysis-wave";
import { useFileWave } from "./analysis-wave-file";
import { formatClock } from "./lightbox/time";
import choices from "./new-analysis/call-choices.module.css";
import { SlideText } from "./report-library/call-parts";
import { VoiceStage } from "./voice-stage/voice-stage";
import styles from "./acquisition-file-stage.module.css";

const SUPPORTED_AUDIO =
  /\.(mp3|mpeg|wav|m4a|m4b|mp4|mov|ogg|flac|amr|awb|aac|3gp|3ga|webm|opus|mkv|mka|aiff|aif|aifc|wma|asf|wmv|caf)$/i;

export type AcquisitionFileStageProps = Readonly<{
  files: readonly File[];
  selectedFile: File | null;
  onSelect: (file: File) => void;
  onRemove: (file: File) => void;
  onClear: () => void;
  onAddFiles: (files: FileList | File[]) => void;
  maxBytes?: number;
  maxMinutes?: number;
  disabled: boolean;
  /** Why no file can be chosen now (no analysis minutes): said under the
   *  button, which is off (Redmi QA on the owner's production build, 13 Nov
   *  2026: Choose a file stayed on for a call that couldn't be analysed). */
  blocked?: string | null;
  /** How much analysis is left, said over Choose a file (orchestrator, 13
   *  Nov 2026): "2 h 41 min of analysis left", "3 hours to try". */
  timeLeft?: string | null;
  /** The chosen call's own choices (language, terms, Analyse), under its
   *  voice. */
  children?: ReactNode;
}>;

// In the limit's own megabytes (1,000,000 bytes): a 104 MB file read "99.2 MB
// · Over size limit" under "Up to 100 MB" (bug report 201).
function fileSize(bytes: number): string {
  if (bytes < 1_000_000) return `${Math.ceil(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/**
 * Adding a call (owner, 22 Dec 2026: the way from a call to its report made
 * new). One picture stays on screen: the call's own voice, at rest until a
 * recording is chosen, then drawn from that recording. Its name is over it, the
 * few choices and the one button are under it, in the thumb's reach.
 */
export function AcquisitionFileStage({
  files,
  selectedFile,
  onSelect,
  onRemove,
  onClear,
  onAddFiles,
  maxBytes,
  maxMinutes,
  disabled,
  blocked = null,
  timeLeft = null,
  children,
}: AcquisitionFileStageProps) {
  const input = useRef<HTMLInputElement>(null);
  const names = useRef<HTMLUListElement>(null);
  const [dragActive, setDragActive] = useState(false);
  const activeFile = files.find((file) => file === selectedFile) ?? null;
  // The chosen call's own wave, measured here before anything is sent.
  const wave = useFileWave(activeFile);
  const hasFiles = files.length > 0;
  const several = files.length > 1;
  const limits = [
    maxBytes !== undefined && maxBytes > 0
      ? `Up to ${Math.floor(maxBytes / 1_000_000)} MB`
      : null,
    maxMinutes !== undefined && maxMinutes > 0
      ? `${maxMinutes} min per call`
      : null,
  ].filter(Boolean);

  // Several names slide sideways: the chosen one is always in sight.
  useEffect(() => {
    const row = names.current;
    const chosen = row?.querySelector<HTMLElement>('li[data-selected="true"]');
    if (!several || !row || !chosen) return;
    const left = chosen.offsetLeft - (row.clientWidth - chosen.offsetWidth) / 2;
    row.scrollTo?.({ left: Math.max(0, left) });
  }, [several, activeFile]);

  function addFiles(value: FileList | File[] | null) {
    if (disabled || !value || value.length === 0) return;
    const chosen = Array.from(value);
    // The first call: the resting voice moves into its place under the name
    // instead of jumping there.
    if (hasFiles) onAddFiles(chosen);
    else void withWaveMorph(() => onAddFiles(chosen));
  }

  function removeFile(file: File) {
    if (several) onRemove(file);
    else void withWaveMorph(() => onRemove(file));
  }

  function chooseFromInput(event: ChangeEvent<HTMLInputElement>) {
    addFiles(event.target.files);
    event.target.value = "";
  }

  function drop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    event.stopPropagation();
    setDragActive(false);
    addFiles(event.dataTransfer.files);
  }

  function problem(file: File): string | null {
    if (maxBytes !== undefined && file.size > maxBytes)
      return "Over size limit";
    if (!SUPPORTED_AUDIO.test(file.name)) return "Unsupported format";
    if (
      file === activeFile &&
      wave &&
      maxMinutes !== undefined &&
      maxMinutes > 0 &&
      wave.duration_ms > maxMinutes * 60_000
    )
      return `Longer than ${maxMinutes} min`;
    return null;
  }

  // The chosen call in one quiet line: its length, its size, and why it can't
  // be sent when it can't.
  const activeProblem = activeFile ? problem(activeFile) : null;
  const facts = activeFile ? (
    <small className={styles.facts}>
      {wave ? (
        <span className={styles.length}>
          {formatClock(wave.duration_ms).replace(/^0(?=\d:)/, "")}
          {" · "}
        </span>
      ) : null}
      {fileSize(activeFile.size)}
      {activeProblem ? (
        <span className={styles.problem}> · {activeProblem}</span>
      ) : null}
    </small>
  ) : hasFiles ? (
    <small className={styles.facts}>Choose which one goes first</small>
  ) : null;

  const remove = (file: File) => (
    <button
      data-sx-feature="analysis_upload_stage_remove"
      className={styles.remove}
      type="button"
      aria-label={`Remove ${file.name}`}
      disabled={disabled}
      onClick={() => removeFile(file)}
    >
      <X size={several ? 16 : 20} aria-hidden="true" />
    </button>
  );

  return (
    <div
      className={styles.stage}
      data-has-files={hasFiles}
      data-drag-active={dragActive}
      role="group"
      aria-label="Add sales call audio files"
      onDragEnter={(event) => {
        event.preventDefault();
        if (!disabled) setDragActive(true);
      }}
      onDragOver={(event) => {
        event.preventDefault();
        if (!disabled) event.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node))
          setDragActive(false);
      }}
      onDrop={drop}
    >
      <div className={styles.call}>
        {hasFiles ? (
          <ul
            ref={names}
            className={styles.names}
            data-several={several}
            aria-label="Added audio files"
          >
            {files.map((file, index) => {
              const selected = file === activeFile;
              return (
                <li
                  data-selected={selected}
                  key={`${file.name}-${file.lastModified}-${index}`}
                >
                  {several ? (
                    <button
                      data-sx-feature="analysis_upload_stage_select"
                      className={styles.pick}
                      type="button"
                      aria-pressed={selected}
                      title={file.name}
                      disabled={
                        disabled ||
                        (!selected &&
                          (!SUPPORTED_AUDIO.test(file.name) ||
                            (maxBytes !== undefined && file.size > maxBytes)))
                      }
                      onClick={() => {
                        if (!selected) onSelect(file);
                      }}
                    >
                      <span>{file.name}</span>
                      {!selected && problem(file) ? (
                        <small>{problem(file)}</small>
                      ) : null}
                    </button>
                  ) : selected ? (
                    <strong className={styles.name} title={file.name}>
                      <SlideText>{file.name}</SlideText>
                    </strong>
                  ) : (
                    <button
                      data-sx-feature="analysis_upload_stage_select"
                      className={styles.name}
                      type="button"
                      disabled={
                        disabled ||
                        !SUPPORTED_AUDIO.test(file.name) ||
                        (maxBytes !== undefined && file.size > maxBytes)
                      }
                      onClick={() => onSelect(file)}
                    >
                      <SlideText>{file.name}</SlideText>
                      {problem(file) ? <small>{problem(file)}</small> : null}
                    </button>
                  )}
                  {remove(file)}
                </li>
              );
            })}
          </ul>
        ) : null}
        {facts}
      </div>

      {/* The same picture in the same place from here to the opened report. */}
      <div
        className={styles.voice}
        style={{ viewTransitionName: CALL_WAVE_TRANSITION }}
      >
        {/* It hums before there is a call, and the chosen call's own shape
            rises out of it; it rests only when nothing can be added. */}
        <VoiceStage
          phase={activeFile || !blocked ? "picked" : "rest"}
          envelope={activeFile ? wave : null}
          label={
            activeFile ? "Your call's voice" : "Waiting for a call recording"
          }
        />
      </div>

      <div className={styles.below}>
        {hasFiles ? (
          children
        ) : (
          <div className={styles.start}>
            <strong className={styles.headline}>
              {dragActive ? (
                "Drop your recordings here"
              ) : (
                // A phone has nothing to drop: it says what a tap does (phone
                // personas ph2-30, 1 Nov 2026). CSS picks the line, so the
                // first paint already has the right one.
                <>
                  <span className={styles.forMouse}>
                    Drop your call recording here
                  </span>
                  <span className={styles.forTouch}>
                    Add your call recording
                  </span>
                </>
              )}
            </strong>
            <span
              className={styles.limits}
              aria-label="Supported audio file limits"
            >
              {limits.join(" · ") || "Audio or video"}
            </span>
          </div>
        )}
        {hasFiles ? (
          <div className={styles.under}>
            <button
              data-sx-feature="analysis_upload_stage_browse"
              className={styles.quiet}
              type="button"
              disabled={disabled}
              onClick={() => input.current?.click()}
            >
              <Plus size={16} strokeWidth={2.4} aria-hidden="true" />
              {dragActive
                ? "Drop it here"
                : several
                  ? "Add another"
                  : "Add another recording"}
            </button>
            {several ? (
              <button
                data-sx-feature="analysis_upload_stage_clear_all"
                className={styles.quiet}
                type="button"
                disabled={disabled}
                onClick={onClear}
              >
                Clear all
              </button>
            ) : null}
          </div>
        ) : (
          <>
            <button
              data-sx-feature="analysis_upload_stage_browse"
              data-guide-here=""
              className={`${choices.main} ${styles.browse}`}
              type="button"
              disabled={disabled || Boolean(blocked)}
              onClick={() => input.current?.click()}
            >
              Choose a file
            </button>
            {/* Its place is kept, so the button stands where Analyse will. */}
            <div className={styles.under}>
              {blocked ? (
                <p className={styles.blocked} role="status">
                  {blocked}
                </p>
              ) : timeLeft ? (
                <span className={styles.timeLeft}>{timeLeft}</span>
              ) : null}
            </div>
          </>
        )}
        <input
          data-sx-feature="analysis_upload_stage_choose_from_input"
          ref={input}
          className={styles.fileInput}
          type="file"
          accept="audio/*,video/*,.mp3,.mpeg,.wav,.m4a,.m4b,.mp4,.mov,.ogg,.flac,.amr,.awb,.aac,.3gp,.3ga,.webm,.opus,.mkv,.mka,.aiff,.aif,.aifc,.wma,.asf,.wmv,.caf"
          multiple
          tabIndex={-1}
          aria-hidden="true"
          disabled={disabled}
          onChange={chooseFromInput}
        />
      </div>
    </div>
  );
}
