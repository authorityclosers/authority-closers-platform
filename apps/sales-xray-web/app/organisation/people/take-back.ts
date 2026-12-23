"use client";

/**
 * A seller's follow-ups handed over by mistake, taken back: from the notice
 * right after, and for the rest of the day from their page. What the other
 * person has worked on since stays with them, and that is said.
 */
import { retryHome } from "../../dashboard/home-load";
import {
  LeadsError,
  readGivenFrom,
  undoBulkJob,
  type BulkJob,
} from "../../leads/leads-client";
import { notify } from "../../notice-center";
import { haptic } from "../../ui/haptics";
import { count } from "../team/team-rows";

/** This seller's leads given out today that can still come back, newest first.
 *  An older server has no such list: then there is nothing to offer. */
export async function readHandedOver(
  personId: string,
  signal?: AbortSignal,
): Promise<BulkJob[]> {
  try {
    const { jobs } = await readGivenFrom(personId, signal);
    return jobs.filter(
      (job) => job.undoable && job.from_person_id === personId,
    );
  } catch (error) {
    if (error instanceof LeadsError && error.status < 500) return [];
    throw error;
  }
}

/** Takes them back and says how many came; true once the server has done it. */
export async function takeBack(
  jobId: string,
  firstName: string,
): Promise<boolean> {
  try {
    const { restored, skipped } = await undoBulkJob(jobId);
    haptic(restored ? "success" : "error");
    notify({
      id: "hand-over",
      tone: restored ? "success" : "info",
      title: restored
        ? `${count(restored, "lead")} back with ${firstName}`
        : "No lead came back",
      message: skipped
        ? `${count(skipped, "lead")} ${skipped === 1 ? "was" : "were"} worked on or moved since, so ${skipped === 1 ? "it stays" : "they stay"}.`
        : undefined,
      timeout: 8000,
    });
    retryHome();
    return true;
  } catch (error) {
    haptic("error");
    notify({
      id: "hand-over",
      tone: "error",
      title: "The leads didn't come back",
      message:
        error instanceof LeadsError
          ? error.message
          : "Check your connection and try again.",
    });
    return false;
  }
}
