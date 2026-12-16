import { useAtomValue } from "@effect/atom-react";
import {
  canHideHostPressureUntilClear,
  type HostPressureHide,
  HostPressureDismissals,
  hideHostPressure,
  shownHostPressureKinds,
} from "@t3tools/client-runtime/host-pressure-dismissals";
import {
  type EnvironmentId,
  HOST_PRESSURE_KINDS,
  type HostPressure,
  type HostPressureKind,
} from "@t3tools/contracts";
import { TriangleAlertIcon, XIcon } from "lucide-react";
import { memo } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useNowMinute } from "../../hooks/useNowMinute";
import { formatBytes } from "../../lib/formatBytes";
import { useServerConfigs } from "../../state/entities";
import { environmentPresentations } from "../../state/presentation";
import { Button, InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";

type Strained = {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly pressure: HostPressure;
  /** Severe kinds this device has not hidden, most actionable first. */
  readonly kinds: ReadonlyArray<HostPressureKind>;
};

const DISMISSALS_KEY = "floripacode:host-pressure-dismissals:v1";

/** Only severe pressure earns a warning: a machine that is merely busy is working as intended. */
export const SidebarHostPressureWarning = memo(function SidebarHostPressureWarning() {
  const configs = useServerConfigs();
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const [dismissals, setDismissals] = useLocalStorage(DISMISSALS_KEY, [], HostPressureDismissals);
  // A timed hide ends on the minute it is due.
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const strained = [...configs].flatMap(([environmentId, config]): ReadonlyArray<Strained> => {
    const pressure = config.hostPressure;
    // A disconnected machine's last sample is stale, not a current warning.
    const connected = presentations.get(environmentId)?.connection.phase === "connected";
    if (!connected || pressure === undefined) return [];
    const kinds = shownHostPressureKinds(dismissals, { environmentId, pressure }, now);
    return kinds.length > 0
      ? [{ environmentId, label: config.environment.label, pressure, kinds }]
      : [];
  });
  if (strained.length === 0) return null;
  const only = strained.length === 1 ? strained[0]! : null;
  // One notice however many machines are strained, so the sidebar never fills with warnings.
  const pillTitle = only === null ? machinesTitle(strained) : kindTitle(only.kinds[0]!, only.label);
  // The click time, not the minute tick, so an hour is a full hour.
  const hide = (choice: HostPressureHide) =>
    setDismissals((current) => hideHostPressure(current, strained, choice, Date.now()));
  const canHideUntilClear = canHideHostPressureUntilClear(strained);
  return (
    <Popover>
      <div className="group/host-pressure relative shrink-0">
        <PopoverTrigger
          render={
            <Button
              variant="warning-outline"
              size="compact"
              data-host-pressure={strained.map((entry) => entry.environmentId).join(" ")}
              className="w-full justify-start"
            />
          }
        >
          <TriangleAlertIcon />
          <span className="mr-5 min-w-0 truncate">{pillTitle}</span>
        </PopoverTrigger>
        {/* The popover still offers every duration. */}
        <span className="absolute inset-y-0 right-1 flex items-center opacity-0 transition-opacity focus-within:opacity-100 group-hover/host-pressure:opacity-100 pointer-coarse:opacity-100">
          <Button
            variant="ghost-warning"
            size="icon-tiny"
            aria-label="Dismiss notice"
            onClick={() => hide(canHideUntilClear ? "untilClear" : "hour")}
          >
            <XIcon className="size-3" />
          </Button>
        </span>
      </div>
      <PopoverPopup side="top" align="start" padding="compact">
        {only === null ? (
          <MachinesDetails strained={strained} />
        ) : (
          <KindExplanations kinds={only.kinds} pressure={only.pressure} machineName={only.label} />
        )}
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/60 pt-2 text-xs">
          <span className="text-muted-foreground">Dismiss notice</span>
          {canHideUntilClear ? (
            <InlineButton onClick={() => hide("untilClear")}>Until it clears</InlineButton>
          ) : null}
          <InlineButton onClick={() => hide("hour")}>For 1 hour</InlineButton>
          <InlineButton onClick={() => hide("tomorrow")}>Until tomorrow</InlineButton>
        </div>
      </PopoverPopup>
    </Popover>
  );
});

function machinesTitle(strained: ReadonlyArray<Strained>): string {
  const count = strained.length;
  const kinds = new Set(strained.map((entry) => entry.kinds[0]!));
  if (kinds.size > 1) return `${count} machines need attention`;
  switch ([...kinds][0]!) {
    case "memory":
      return `Memory is slowing agents on ${count} machines`;
    case "disk":
      return `${count} machines are almost out of disk space`;
    case "cpu":
      return `${count} machines are overloaded`;
  }
}

function kindTitle(kind: HostPressureKind, name: string | null): string {
  switch (kind) {
    case "memory":
      return name === null
        ? "Memory is slowing agents down"
        : `Memory is slowing agents on ${name}`;
    case "disk":
      return name === null ? "Almost out of disk space" : `${name} is almost out of disk space`;
    case "cpu":
      return name === null ? "Machine overloaded" : `${name} is overloaded`;
  }
}

/** Without a single machine's reading, the disk explanation leaves out the free space. */
function kindExplanation(kind: HostPressureKind, pressure: HostPressure | null): string {
  switch (kind) {
    case "memory":
      return "Agents keep waiting while the system frees up memory, so they may stop responding.";
    case "disk":
      return pressure === null || pressure.diskFreeBytes === null
        ? "Agents fail once the disk is full. Remove worktrees you no longer need."
        : `${formatBytes(pressure.diskFreeBytes)} left where Floripa Code keeps its data and worktrees. Agents fail once it is full. Remove worktrees you no longer need.`;
    case "cpu":
      return "Work waits for a free CPU most of the time, so agents and builds run slowly.";
  }
}

function KindExplanations(props: {
  readonly kinds: ReadonlyArray<HostPressureKind>;
  readonly pressure: HostPressure | null;
  readonly machineName: string | null;
}) {
  return props.kinds.map((kind, index) => (
    <div key={kind} className={index === 0 ? undefined : "mt-3"}>
      <PopoverTitle>{kindTitle(kind, props.machineName)}</PopoverTitle>
      <p className="mt-1 max-w-64 text-2xs text-muted-foreground">
        {kindExplanation(kind, props.pressure)}
      </p>
    </div>
  ));
}

/** Each problem is explained once; each machine then lists its own problems. */
function MachinesDetails(props: { readonly strained: ReadonlyArray<Strained> }) {
  const kinds = HOST_PRESSURE_KINDS.filter((kind) =>
    props.strained.some((entry) => entry.kinds.includes(kind)),
  );
  return (
    <>
      <KindExplanations kinds={kinds} pressure={null} machineName={null} />
      {props.strained.map((entry) => (
        <section key={entry.environmentId} className="mt-3 border-t border-border/60 pt-2">
          <p className="truncate text-xs font-medium">{entry.label}</p>
          {kinds.length > 1 ? (
            <p className="mt-0.5 text-2xs text-muted-foreground">
              {entry.kinds.map((kind) => kindTitle(kind, null)).join(" · ")}
            </p>
          ) : null}
        </section>
      ))}
    </>
  );
}
