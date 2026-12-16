import { resolveChecks } from "./github.mjs";
import { nonEmpty } from "./types.mjs";
import { headRunStates } from "./workflow-runs.mjs";

/** @typedef {Pick<import("./landing.mjs").LandingRevision, "context" | "headRefOid">} Head */
/**
 * `isActive` is a pure check: true while `cancelId` has already been observed
 * on `head` in an accepted snapshot. `isConfirmed` is a pure check: true once
 * `cancelId` has persisted on `head` for the confirmation window across
 * accepted snapshots. `observe` commits the active confirmation IDs of an
 * accepted snapshot, clearing any that are no longer active.
 *
 * @typedef {object} CancelConfirmer
 * @property {(head: Head, cancelId: string) => boolean} isActive
 * @property {(head: Head, cancelId: string) => boolean} isConfirmed
 * @property {(head: Head, activeCancelIds: ReadonlySet<string>) => void} observe
 */

const alwaysConfirmsCancel = {
  isActive: () => false,
  isConfirmed: () => true,
  observe: () => {},
};

// No check read shows a suite with no runs, such as a fork workflow waiting for
// maintainer approval, so the head's suites are read before its CI counts as
// clean or absent.
export async function resolveHeadChecks(
  reader,
  facts,
  expectedApps = [],
  confirmCancel = alwaysConfirmsCancel
) {
  const { read, unfollowedCancelIds, replacedCancels, allReplaced } =
    await withoutReplacedCancels(
      reader,
      facts,
      await resolveChecks(reader, facts.context),
      confirmCancel
    );
  if (
    !allReplaced &&
    read.checks.some(
      (check) => check.kind === "failed" || check.kind === "pending"
    )
  )
    return {
      ...read,
      queuedWithoutRuns: [],
      unfollowedCancelIds,
      replacedCancels,
    };
  const suites = await reader.unsettledSuites(
    facts.context,
    facts.headRefOid,
    read.kind,
    expectedApps
  );
  const { queuedWithoutRuns } = suites;
  const suiteChecks = nonEmpty(suites.checks);
  if (allReplaced) {
    // If every listed check was replaced by a newer run, prefer any suite
    // check (such as a zero-job startup_failure) before falling back to
    // synthetic pending while a successful replacement's jobs appear.
    if (suiteChecks !== null)
      return {
        kind: "reported",
        source: "check-suites",
        checks: suiteChecks,
        queuedWithoutRuns,
        unfollowedCancelIds,
        replacedCancels,
      };
    const waiting = nonEmpty(
      replacedCancels.map((check) => ({
        ...check,
        kind: "pending",
        description: "cancelled check replaced by a newer run not yet listed",
      }))
    );
    return {
      ...(waiting === null || read.kind !== "reported"
        ? read
        : { ...read, checks: waiting }),
      queuedWithoutRuns,
      unfollowedCancelIds,
      replacedCancels,
    };
  }
  if (suiteChecks === null)
    return {
      ...read,
      queuedWithoutRuns,
      unfollowedCancelIds,
      replacedCancels,
    };
  return read.kind === "reported"
    ? {
        ...read,
        checks: [...read.checks, ...suiteChecks],
        queuedWithoutRuns,
        unfollowedCancelIds,
        replacedCancels,
      }
    : {
        kind: "reported",
        source: "check-suites",
        checks: suiteChecks,
        queuedWithoutRuns,
        unfollowedCancelIds,
        replacedCancels,
      };
}

const RUN_ID = /\/actions\/runs\/(\d+)(?:\/|$)/;
const cancelledRunId = (check) => {
  if (check.kind !== "failed" || check.reportedState !== "CANCELLED")
    return null;
  const match = RUN_ID.exec(check.link);
  return match === null ? null : Number(match[1]);
};

// gh lists a job of a cancelled workflow run when no job of a later run has
// its name, as when the run was cancelled before its matrix expanded, or when
// cancel-in-progress cancelled it and the later run has not started that job
// yet. A later run of the same workflow and event on the head that finished,
// by succeeding or failing to start, replaces it, and its own checks then
// decide. While the cancelled run or a later run is still going, the check is
// pending: cancel-in-progress cancels jobs before the runs list shows the
// later run, and gh lists only the jobs a run has started. A cancelled check
// whose run finished with nothing following it, as when someone cancelled the
// run, stays failed once confirmed across polls. When every listed check was
// replaced, the caller checks suites first (so a zero-job startup_failure
// still fails) and otherwise holds them pending rather than restoring stale
// failures. When another check failed, the verdict is already decided and the
// runs go unread.
async function withoutReplacedCancels(reader, facts, read, confirmCancel) {
  const unfollowedCancelIds = new Set();
  const replacedCancels = [];
  if (
    read.kind !== "reported" ||
    read.checks.every((check) => cancelledRunId(check) === null) ||
    read.checks.some(
      (check) => check.kind === "failed" && cancelledRunId(check) === null
    )
  )
    return {
      read,
      unfollowedCancelIds,
      replacedCancels,
      allReplaced: false,
    };
  const { replaced, unfinished, attempts } = headRunStates(
    await reader.workflowRunPages(facts.context, facts.headRefOid),
    facts.headRefOid
  );
  const checks = nonEmpty(
    read.checks.flatMap((check) => {
      const runId = cancelledRunId(check);
      if (runId === null) return [check];
      const attempt = attempts.get(runId) ?? 0;
      if (replaced.has(runId)) {
        replacedCancels.push(check);
        return [];
      }
      if (unfinished.has(runId))
        return [
          {
            ...check,
            kind: "pending",
            description: "cancelled while its workflow is still running",
          },
        ];
      const cancelId = `unfollowed:${runId}:${attempt}`;
      unfollowedCancelIds.add(cancelId);
      if (!confirmCancel.isConfirmed(facts, cancelId))
        return [
          {
            ...check,
            kind: "pending",
            description:
              "cancelled check waiting to confirm no replacement run",
          },
        ];
      return [check];
    })
  );
  if (checks !== null)
    return {
      read: { ...read, checks },
      unfollowedCancelIds,
      replacedCancels,
      allReplaced: false,
    };
  return {
    read,
    unfollowedCancelIds,
    replacedCancels,
    allReplaced: replacedCancels.length > 0,
  };
}
