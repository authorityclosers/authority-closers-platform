/**
 * Where a call's ticked promises are kept on this device (call-signals.tsx
 * draws them). Apart from the report's parts, so the frame's list of recent
 * calls forgets a deleted call's without loading them on every page.
 */

export const DONE_EVENT = "sales-xray:promises-done";
export const doneKey = (callId: string) => `ac.xray.promises-done.v1:${callId}`;

/** Removes this call's ticked promises after server deletion succeeds. */
export function clearPromisesDone(callId: string): boolean {
  try {
    localStorage.removeItem(doneKey(callId));
  } catch {
    return false;
  }
  window.dispatchEvent(new Event(DONE_EVENT));
  return true;
}
