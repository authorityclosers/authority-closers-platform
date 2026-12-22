"use client";

import {
  AudioLines,
  Check,
  Clock3,
  FileAudio,
  HardDrive,
  Plus,
  X,
} from "lucide-react";
import { useRef, useState, type ChangeEvent, type DragEvent } from "react";

import { AnalysisWave, CALL_WAVE_TRANSITION } from "./analysis-wave";
import { useFileWave } from "./analysis-wave-file";
import { formatClock } from "./lightbox/time";
import { SlideText } from "./report-library/call-parts";
import styles from "./acquisition-file-stage.module.css";

const PAGE_SIZE = 4;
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
}>;

// In the limit's own megabytes (1,000,000 bytes): a 104 MB file read "99.2 MB
// · Over size limit" under "Up to 100 MB" (bug report 201).
function fileSize(bytes: number): string {
  if (bytes < 1_000_000) return `${Math.ceil(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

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
}: AcquisitionFileStageProps) {
  const input = useRef<HTMLInputElement>(null);
  const [dragActive, setDragActive] = useState(false);
  const [page, setPage] = useState(0);
  const pageCount = Math.ceil(files.length / PAGE_SIZE);
  const currentPage = Math.min(page, Math.max(0, pageCount - 1));
  const visibleFiles = files.slice(
    currentPage * PAGE_SIZE,
    (currentPage + 1) * PAGE_SIZE,
  );
  const activeFile = files.find((file) => file === selectedFile) ?? null;
  // The chosen call's own wave, measured here before anything is sent.
  const wave = useFileWave(activeFile);
  const hasFiles = files.length > 0;
  const limits = [
    "Audio or video recordings",
    maxBytes !== undefined && maxBytes > 0
      ? `up to ${Math.floor(maxBytes / 1_000_000)} MB`
      : null,
    maxMinutes !== undefined && maxMinutes > 0
      ? `${maxMinutes} min per call`
      : null,
  ].filter(Boolean);

  function addFiles(value: FileList | File[] | null) {
    if (disabled || !value || value.length === 0) return;
    onAddFiles(Array.from(value));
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

  return (
    <div className={styles.stage} data-has-files={hasFiles}>
      <div
        className={styles.dropArea}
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
        {/* No drawn wave before there is a file: a wave stands for a real
            recording (simplify pass, owner approved 2 Nov 2026). */}
        {hasFiles ? (
          <span className={styles.cloud} aria-hidden="true">
            <Plus size={21} />
          </span>
        ) : null}
        <div className={styles.dropCopy}>
          <strong>
            {dragActive ? (
              "Drop your recordings here"
            ) : hasFiles ? (
              "Add another recording"
            ) : (
              // A phone has nothing to drop: it says what a tap does (phone
              // personas ph2-30, 1 Nov 2026). CSS picks the line, so the
              // first paint already has the right one.
              <>
                <span className={styles.forMouse}>
                  Drop your call recording here
                </span>
                <span className={styles.forTouch}>Add your call recording</span>
              </>
            )}
          </strong>
          {hasFiles ? null : (
            <span
              className={styles.limits}
              aria-label="Supported audio file limits"
            >
              {limits.join(" · ")}
            </span>
          )}
          {timeLeft && !blocked && !hasFiles ? (
            <span className={styles.timeLeft}>{timeLeft}</span>
          ) : null}
          <button
            data-sx-feature="analysis_upload_stage_browse"
            className={styles.browse}
            type="button"
            disabled={disabled || Boolean(blocked)}
            onClick={() => input.current?.click()}
          >
            {hasFiles ? "Choose another file" : "Choose a file"}
          </button>
          {blocked ? (
            <p className={styles.blocked} role="status">
              {blocked}
            </p>
          ) : null}
        </div>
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
        {hasFiles ? (
          <div
            className={styles.facts}
            aria-label="Supported audio file limits"
          >
            <span>
              <FileAudio size={16} aria-hidden="true" />
              Audio or video recordings
            </span>
            {maxBytes !== undefined && maxBytes > 0 ? (
              <span>
                <HardDrive size={16} aria-hidden="true" />
                Up to {Math.floor(maxBytes / 1_000_000)} MB
              </span>
            ) : null}
            {maxMinutes !== undefined && maxMinutes > 0 ? (
              <span>
                <Clock3 size={16} aria-hidden="true" />
                {maxMinutes} min per call
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      {hasFiles ? (
        <div className={styles.selection}>
          <div className={styles.selectionHeader}>
            <div>
              <strong>
                {files.length} {files.length === 1 ? "file" : "files"} added
              </strong>
              <small>
                {!activeFile
                  ? "Choose which one goes first"
                  : files.length > 1
                    ? "Analysed one after another"
                    : "Ready to analyse"}
              </small>
            </div>
            <button
              data-sx-feature="analysis_upload_stage_clear_all"
              className={styles.clear}
              type="button"
              disabled={disabled}
              onClick={onClear}
            >
              Clear all
            </button>
          </div>
          <ul className={styles.fileList} aria-label="Added audio files">
            {visibleFiles.map((file, index) => {
              const oversized = maxBytes !== undefined && file.size > maxBytes;
              const unsupported = !SUPPORTED_AUDIO.test(file.name);
              const selectable = !oversized && !unsupported;
              const selected = file === activeFile;
              const length =
                selected && wave
                  ? formatClock(wave.duration_ms).replace(/^0(?=\d:)/, "")
                  : null;
              const overLength =
                selected &&
                wave !== null &&
                maxMinutes !== undefined &&
                maxMinutes > 0 &&
                wave.duration_ms > maxMinutes * 60_000;
              return (
                <li
                  className={styles.fileCard}
                  data-selected={selected}
                  key={`${file.name}-${file.lastModified}-${currentPage * PAGE_SIZE + index}`}
                >
                  <span className={styles.fileIcon} aria-hidden="true">
                    <AudioLines size={23} />
                  </span>
                  <span className={styles.fileCopy}>
                    <strong title={file.name}>
                      <SlideText>{file.name}</SlideText>
                    </strong>
                    <small>
                      {fileSize(file.size)}
                      {length ? ` · ${length}` : ""}
                      {oversized
                        ? " · Over size limit"
                        : unsupported
                          ? " · Unsupported format"
                          : overLength
                            ? ` · Longer than ${maxMinutes} min`
                            : " · Recording"}
                    </small>
                  </span>
                  {selected ? (
                    <span className={styles.selectedBadge}>
                      <Check size={15} aria-hidden="true" />
                      Selected
                    </span>
                  ) : (
                    <button
                      data-sx-feature="analysis_upload_stage_select"
                      className={styles.select}
                      type="button"
                      disabled={disabled || !selectable}
                      onClick={() => onSelect(file)}
                    >
                      Select
                    </button>
                  )}
                  <button
                    data-sx-feature="analysis_upload_stage_remove"
                    className={styles.remove}
                    type="button"
                    aria-label={`Remove ${file.name}`}
                    disabled={disabled}
                    onClick={() => onRemove(file)}
                  >
                    <X size={19} aria-hidden="true" />
                  </button>
                  {selected && selectable ? (
                    // Room kept from the start: the quiet motif reshapes
                    // into this call's wave once it is measured.
                    <span className={styles.fileWave}>
                      <AnalysisWave
                        envelope={wave}
                        played={0}
                        state={wave ? "still" : "idle"}
                        compact
                        transitionName={CALL_WAVE_TRANSITION}
                      />
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {pageCount > 1 ? (
            <div className={styles.pagination}>
              <button
                data-sx-feature="analysis_upload_stage_previous"
                type="button"
                disabled={disabled || currentPage === 0}
                onClick={() => setPage(currentPage - 1)}
              >
                Previous
              </button>
              <span>
                Files {currentPage * PAGE_SIZE + 1}–
                {Math.min((currentPage + 1) * PAGE_SIZE, files.length)} of{" "}
                {files.length}
              </span>
              <button
                data-sx-feature="analysis_upload_stage_next"
                type="button"
                disabled={disabled || currentPage >= pageCount - 1}
                onClick={() => setPage(currentPage + 1)}
              >
                Next
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
