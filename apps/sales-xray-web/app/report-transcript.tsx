"use client";

import { useMemo, useState } from "react";
import { voicesOf } from "./call-data";
import { formatClock } from "./lightbox/time";
import type { Transcript, TranscriptSegment } from "./report-contract";
import { getReportUiCopy, type ReportDisplayLanguage } from "./report-ui-copy";
import { useReportInline, useReportReading } from "./report-reading-context";
import styles from "./report-transcript.module.css";
import { getShellState } from "./shell/shell-store";
import {
  speakerName,
  useSpeakerProfiles,
  voiceStyle,
} from "./speaker-profiles";
import { confirmedRoles } from "./sales-signals";
import { RichText } from "./report-entities";
import { Picker } from "./ui/picker";

// Spoken lines show only the mentions worth a glance, so they stay calm.
const TRANSCRIPT_KINDS = [
  "brand",
  "program",
  "money",
  "place",
  "document",
  "video",
  "team",
] as const;

const PAGE_SIZE = 50;
const ALL_SPEAKERS = "all";

function speakerKey(speakerId: string | null): string {
  return speakerId === null ? "unlabelled" : `speaker:${speakerId}`;
}

function speakerLabel(
  speakerId: string | null,
  unlabelledLabel: string,
): string {
  return speakerId ?? unlabelledLabel;
}

/** Visible times are mm:ss (h:mm:ss from one hour); seeks keep source milliseconds. */
export function formatTranscriptTime(milliseconds: number): string {
  return formatClock(milliseconds);
}

export type ReportTranscriptProps = {
  transcript: Transcript;
  onSelect: (segment: TranscriptSegment) => void;
  language?: ReportDisplayLanguage;
  /** With a call, speakers show the names and colours set on the call map. */
  callId?: string | null;
};

export function ReportTranscript({
  transcript,
  onSelect,
  language = "en",
  callId = null,
}: ReportTranscriptProps) {
  const reading = useReportReading();
  const inline = useReportInline();
  const copy = getReportUiCopy(language);
  const { profiles } = useSpeakerProfiles(callId);
  const accountName = getShellState().profileName;
  const voices = useMemo(() => voicesOf(transcript), [transcript]);
  const roles = confirmedRoles(
    voices,
    Object.fromEntries(voices.map((id) => [id, profiles[id]?.role])),
  );
  const named = callId !== null;
  const labelOf = useMemo(
    () => (speakerId: string | null) =>
      named && speakerId !== null
        ? speakerName(
            voices.indexOf(speakerId),
            profiles[speakerId],
            accountName,
          )
        : speakerLabel(speakerId, copy.unlabelledSpeaker),
    [accountName, copy.unlabelledSpeaker, named, profiles, voices],
  );
  const [query, setQuery] = useState("");
  const [selectedSpeaker, setSelectedSpeaker] = useState(ALL_SPEAKERS);
  const [pagination, setPagination] = useState({ key: "", count: PAGE_SIZE });
  const paginationKey = `${transcript.source_sha256}\u0000${transcript.revision}\u0000${selectedSpeaker}\u0000${query}`;

  const speakerOptions = useMemo(() => {
    const options = new Map<string, string>();
    transcript.segments.forEach((segment) => {
      options.set(speakerKey(segment.speaker_id), labelOf(segment.speaker_id));
    });
    return [...options.entries()];
  }, [labelOf, transcript]);

  const filteredSegments = useMemo(() => {
    if (reading) return transcript.segments;
    const normalizedQuery = query.trim().toLowerCase();
    return transcript.segments.filter((segment) => {
      const matchesSpeaker =
        selectedSpeaker === ALL_SPEAKERS ||
        speakerKey(segment.speaker_id) === selectedSpeaker;
      const matchesPhrase =
        !normalizedQuery ||
        segment.text.toLowerCase().includes(normalizedQuery);
      return matchesSpeaker && matchesPhrase;
    });
  }, [query, reading, selectedSpeaker, transcript]);

  const visibleCount = reading
    ? filteredSegments.length
    : pagination.key === paginationKey
      ? pagination.count
      : PAGE_SIZE;
  const visibleSegments = filteredSegments.slice(0, visibleCount);
  const remainingCount = filteredSegments.length - visibleSegments.length;
  const resultLabel = reading
    ? `${filteredSegments.length} ${copy.segmentsLabel}`
    : query.trim() || selectedSpeaker !== ALL_SPEAKERS
      ? `${filteredSegments.length} ${copy.matchingSegments}`
      : `${filteredSegments.length} ${copy.segmentsLabel}`;

  return (
    <details
      className={styles.root}
      open={inline}
      data-reading={reading || undefined}
    >
      <summary
        data-sx-feature="report_transcript_summary"
        className={styles.summary}
        hidden={inline}
      >
        <span>{copy.transcriptTitle}</span>
        <span className={styles.summaryMeta}>
          {transcript.segments.length} {copy.segmentsLabel}
        </span>
      </summary>
      <div className={styles.body}>
        <div
          className={styles.controls}
          role="search"
          aria-label={copy.searchLabel}
          hidden={reading}
        >
          <label className={styles.field}>
            <span>{copy.searchLabel}</span>
            <input
              data-sx-feature="report_transcript_search"
              data-sx-search=""
              data-sx-results={filteredSegments.length}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={copy.searchPlaceholder}
              aria-label={copy.searchInputLabel}
            />
          </label>
          {speakerOptions.length > 0 && (
            <label className={styles.field}>
              <span>{copy.speakerLabel}</span>
              <Picker
                data-sx-feature="report_transcript_speaker_filter_label"
                telemetryValues={{ "": "all" }}
                title={copy.speakerFilterLabel}
                ariaLabel={copy.speakerFilterLabel}
                value={
                  selectedSpeaker === ALL_SPEAKERS ? null : selectedSpeaker
                }
                all={{ label: copy.allSpeakers }}
                options={speakerOptions.map(([value, label]) => ({
                  key: value,
                  label,
                }))}
                onChange={(key) => setSelectedSpeaker(key ?? ALL_SPEAKERS)}
              />
            </label>
          )}
        </div>
        <p className={styles.note}>
          {named ? copy.speakerNamesNote : copy.speakerNote}
        </p>
        <p className={styles.count} role="status" aria-live="polite">
          {resultLabel} · {copy.showing} {visibleSegments.length}
        </p>
        {visibleSegments.length > 0 ? (
          <div className={styles.list}>
            {visibleSegments.map((segment) => {
              const start = formatTranscriptTime(segment.start_ms);
              const end = formatTranscriptTime(segment.end_ms);
              return (
                <button
                  data-sx-feature="report_transcript_segment"
                  className={styles.segment}
                  key={segment.id}
                  type="button"
                  data-segment-id={segment.id}
                  data-start-ms={segment.start_ms}
                  data-end-ms={segment.end_ms}
                  aria-label={`${start} to ${end}: ${segment.text}`}
                  onClick={() => onSelect(segment)}
                >
                  <span className={styles.timestamp}>
                    {start}–{end}
                  </span>
                  <span
                    className={styles.speaker}
                    data-named={
                      named && segment.speaker_id !== null ? "" : undefined
                    }
                    style={
                      named && segment.speaker_id !== null
                        ? voiceStyle(voices.indexOf(segment.speaker_id))
                        : undefined
                    }
                  >
                    {labelOf(segment.speaker_id)}
                  </span>
                  <span className={styles.text}>
                    <RichText
                      text={segment.text}
                      kinds={TRANSCRIPT_KINDS}
                      brandMarks={roles?.prospect === segment.speaker_id}
                    />
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <p className={styles.empty}>{copy.noMatches}</p>
        )}
        {remainingCount > 0 && (
          <button
            data-sx-feature="report_transcript_pagination"
            className={styles.loadMore}
            type="button"
            onClick={() =>
              setPagination({
                key: paginationKey,
                count: Math.min(
                  visibleCount + PAGE_SIZE,
                  filteredSegments.length,
                ),
              })
            }
          >
            {copy.loadMore(Math.min(PAGE_SIZE, remainingCount))}
          </button>
        )}
      </div>
    </details>
  );
}
