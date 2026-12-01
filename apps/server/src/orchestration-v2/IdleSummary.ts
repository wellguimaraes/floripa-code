import type { OrchestrationV2Run } from "@t3tools/contracts";

type IdleSummaryRunFields = Pick<
  OrchestrationV2Run,
  "id" | "ordinal" | "status" | "startedAt" | "completedAt"
>;

/**
 * The run an idle recap would follow: the thread's latest run, once it ended.
 * A queued message the user cancelled before it started is not activity.
 */
export function idleSummaryRun<R extends IdleSummaryRunFields>(
  runs: ReadonlyArray<R>,
): (R & { readonly completedAt: NonNullable<R["completedAt"]> }) | undefined {
  let latest: R | undefined;
  for (const run of runs) {
    if (run.status === "cancelled" && run.startedAt === null) continue;
    if (latest === undefined || run.ordinal > latest.ordinal) latest = run;
  }
  if (
    latest === undefined ||
    latest.completedAt === null ||
    (latest.status !== "completed" && latest.status !== "interrupted" && latest.status !== "failed")
  ) {
    return undefined;
  }
  return latest as R & { readonly completedAt: NonNullable<R["completedAt"]> };
}
