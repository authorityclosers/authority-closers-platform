/**
 * A recording chosen on Reports' upload screen (Dipak's Reports V4 spec,
 * section 18: "Choose audio file", then "the application's existing upload
 * and analysis process") travels to New analysis, which takes it as if it had
 * been chosen there: the same checks, consent and Analyse. Memory only, for
 * one navigation: a reload drops it.
 */

let handed: readonly File[] = [];

export function handOverRecording(...files: File[]): void {
  handed = files;
}

/** The recordings waiting for New analysis, once: taking them clears them. */
export function takeHandedRecordings(): File[] {
  const files = [...handed];
  handed = [];
  return files;
}

/** Every audio file the server takes (conversation_intelligence/contracts
 *  AudioType), named on the screen as sliding chips (owner, live bench, 15 Dec
 *  2026: "the files our system can actually take"). */
export const RECORDING_KINDS = [
  "MP3",
  "WAV",
  "M4A",
  "AAC",
  "OGG",
  "OPUS",
  "FLAC",
  "AMR",
  "3GP",
  "WEBM",
  "AIFF",
  "CAF",
  "WMA",
] as const;
export const RECORDING_ACCEPT = `audio/*,${RECORDING_KINDS.map((kind) => `.${kind.toLowerCase()}`).join(",")},.aif`;
export const RECORDING_FORMATS = RECORDING_KINDS.join(" · ");
