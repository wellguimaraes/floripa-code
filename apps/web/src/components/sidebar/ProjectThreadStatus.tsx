import { CheckIcon, CircleQuestionMarkIcon, CircleXIcon } from "lucide-react";
import { useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { formatRelativeTimeLabel, replyAgeBand } from "../../timestampFormat";
import type { SidebarThreadSummary } from "../../types";
import type { ThreadStatusPill } from "../Sidebar.logic";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

function statusColor(status: ThreadStatusPill) {
  switch (status.label) {
    case "Awaiting Input":
    case "Pending Approval":
      return "text-sidebar-question";
    case "Failed":
    case "Limited":
      return "text-error";
    default:
      return status.colorClass;
  }
}

const timeColors = {
  within5m: "text-success-foreground",
  within1h: "text-warning-foreground",
  within12h: "text-error-foreground",
  older: "text-secondary-label",
};

export function projectThreadTimeColor(status: ThreadStatusPill | null, at: string) {
  return status ? statusColor(status) : timeColors[replyAgeBand(at)];
}

export function ThreadRelativeTime({
  at,
  status,
}: {
  at: string;
  status: ThreadStatusPill | null;
}) {
  useNowMinute();
  return (
    <time dateTime={at} className={`text-3xs tabular-nums ${projectThreadTimeColor(status, at)}`}>
      {formatRelativeTimeLabel(at)}
    </time>
  );
}

export function ProjectThreadStatus({ status }: { status: ThreadStatusPill }) {
  let icon;
  switch (status.label) {
    case "Working":
    case "Connecting":
      icon = <Spinner aria-hidden size="md" />;
      break;
    case "Awaiting Input":
    case "Pending Approval":
      icon = <CircleQuestionMarkIcon aria-hidden className="size-4" />;
      break;
    case "Failed":
    case "Limited":
      icon = <CircleXIcon aria-hidden className="size-4" />;
      break;
    case "Completed":
      icon = <CheckIcon aria-hidden className="size-4" />;
      break;
    default:
      icon = <span aria-hidden className="size-[9px] rounded-full bg-current" />;
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label={status.label}
            className={`inline-flex size-4 shrink-0 items-center justify-center ${statusColor(status)}`}
          />
        }
      >
        {icon}
      </TooltipTrigger>
      <TooltipPopup side="top">{status.label}</TooltipPopup>
    </Tooltip>
  );
}

export function ThreadCompletion({
  thread,
  status,
}: {
  thread: Pick<SidebarThreadSummary, "latestRun" | "runtime">;
  status: ThreadStatusPill | null;
}) {
  const run = thread.latestRun;
  const workingId = status?.pulse ? (thread.runtime?.activeRunId ?? run?.runId ?? null) : null;
  // Only celebrate a run this row saw working. Mounting a finished thread or
  // changing its unread marker must never play the animation.
  const [observedId, setObservedId] = useState(workingId);
  const finished =
    observedId !== null &&
    run?.runId === observedId &&
    run.status === "completed" &&
    (status === null || status.label === "Completed" || status.label === "Plan Ready");
  if (!finished) {
    if (observedId !== workingId) setObservedId(workingId);
    return null;
  }

  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center bg-success text-white thread-completion"
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) setObservedId(null);
      }}
    >
      <CheckIcon className="size-7" strokeWidth={3} />
    </span>
  );
}
