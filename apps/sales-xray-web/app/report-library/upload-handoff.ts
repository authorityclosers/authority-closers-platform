/**
 * A recording chosen on Reports' upload screen (Dipak's Reports V4 spec,
 * section 18: "Choose audio file", then "the application's existing upload
 * and analysis process") travels to New analysis, which takes it as if it had
 * been chosen there: the same checks, consent and Analyse. Memory only, for
 * one navigation: a reload drops it.
 */

let handed: readonly File[] = [];
const takers = new Set<() => void>();

export function handOverRecording(...files: File[]): void {
  handed = files;
  takers.forEach((take) => take());
}

/** New analysis, while it is open, hears that recordings have come. */
export function onHandedRecordings(take: () => void): () => void {
  takers.add(take);
  return () => {
    takers.delete(take);
  };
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
/** The same files for the computer: "Open with" on a recording offers the
 *  installed app (app/manifest.ts). */
export const RECORDING_TYPES: Record<string, string[]> = {
  "audio/mpeg": [".mp3"],
  "audio/wav": [".wav"],
  "audio/mp4": [".m4a"],
  "audio/aac": [".aac"],
  "audio/ogg": [".ogg", ".opus"],
  "audio/flac": [".flac"],
  "audio/amr": [".amr"],
  "audio/3gpp": [".3gp"],
  "audio/webm": [".webm"],
  "audio/aiff": [".aiff", ".aif"],
  "audio/x-caf": [".caf"],
  "audio/x-ms-wma": [".wma"],
};
export const RECORDING_ACCEPT = `audio/*,${RECORDING_KINDS.map((kind) => `.${kind.toLowerCase()}`).join(",")},.aif`;
export const RECORDING_FORMATS = RECORDING_KINDS.join(" · ");
