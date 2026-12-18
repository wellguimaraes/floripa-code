import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import { ProviderDriverKind, type ServerProvider } from "@t3tools/contracts";
import {
  resolveThreadCurrentPullRequestLink,
  visibleThreadPullRequests,
} from "@t3tools/shared/threadPullRequests";
import { type MouseEventHandler, useLayoutEffect, useRef, useState } from "react";
import { useSupportsMultiplePullRequests } from "../../hooks/useSupportsMultiplePullRequests";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import type { SidebarThreadSummary } from "../../types";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { getTriggerDisplayModelLabel } from "../chat/providerIconUtils";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import {
  linkedPullRequestSnapshotStatus,
  prStatusIndicator,
  PrStatusTooltipContent,
  useLinkedThreadPullRequest,
  type LinkedThreadPullRequestStatus,
} from "../ThreadStatusIndicators";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { worktreeLabel } from "../world/worktreeLabel";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function ThreadProviderIcon({
  thread,
  providers,
}: {
  thread: SidebarThreadSummary;
  providers: readonly ServerProvider[] | undefined;
}) {
  const instanceId = thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
  const provider = providers?.find((entry) => entry.instanceId === instanceId);
  const name = provider ? resolveProviderInstanceDisplayName(provider) : instanceId;
  const model = provider?.models.find((entry) => entry.slug === thread.modelSelection.model);
  const label = model ? getTriggerDisplayModelLabel(model) : thread.modelSelection.model;
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span role="img" aria-label={name} className="inline-flex shrink-0" />}
      >
        <ProviderInstanceIcon
          driverKind={provider?.driver ?? ProviderDriverKind.make(instanceId)}
          displayName={name}
          acpRegistryIconUrl={provider?.iconUrl}
          iconClassName="size-3.5"
        />
      </TooltipTrigger>
      <TooltipPopup side="top">
        {name} · {label}
      </TooltipPopup>
    </Tooltip>
  );
}

type OpenPullRequest = MouseEventHandler<HTMLAnchorElement>;

function PullRequestLink({
  link,
  status,
  showNumber,
  description,
  onOpen,
}: {
  link: { number: number; url: string };
  status: LinkedThreadPullRequestStatus | null;
  showNumber: boolean;
  description?: string;
  onOpen: OpenPullRequest;
}) {
  const indicator = prStatusIndicator(status?.pr ?? null, status?.sourceControlProvider);
  const Icon = indicator?.Icon ?? PullRequestGlyph.pullRequest;
  const label = indicator?.tooltip ?? `PR #${link.number}, status pending`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <a
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={label}
            className={cn(
              "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-sm tabular-nums outline-hidden hover:underline focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
              description && "w-full py-1",
              indicator?.colorClass ?? "text-muted-foreground",
            )}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={onOpen}
          />
        }
      >
        <Icon aria-hidden className="size-3" />
        {showNumber && <span>#{link.number}</span>}
        {description && (
          <span className="ml-1 truncate text-popover-foreground">{description}</span>
        )}
      </TooltipTrigger>
      <TooltipPopup side="top">
        {indicator ? <PrStatusTooltipContent status={indicator} /> : label}
      </TooltipPopup>
    </Tooltip>
  );
}

type PullRequests = SidebarThreadSummary["pullRequests"];

export function ProjectThreadDetails({
  thread,
  onOpen,
}: {
  thread: Pick<SidebarThreadSummary, "pullRequests" | "branch" | "worktreePath">;
  onOpen: OpenPullRequest;
}) {
  const links = visibleThreadPullRequests(thread.pullRequests);
  if (links.length > 0) return <ProjectThreadPullRequests links={links} onOpen={onOpen} />;

  const label = thread.branch ?? worktreeLabel(thread);
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="truncate">{label}</span>} />
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}

function MorePullRequests({ links, onOpen }: { links: PullRequests; onOpen: OpenPullRequest }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            className="cursor-pointer truncate rounded-sm hover:underline focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
          />
        }
        aria-label={`Show ${links.length} more pull request${links.length === 1 ? "" : "s"}`}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        {links.length} more
      </PopoverTrigger>
      <PopoverPopup
        width="sm"
        padding="compact"
        align="start"
        aria-label="More pull requests"
        onClick={(event) => event.stopPropagation()}
        onContextMenu={(event) => event.stopPropagation()}
      >
        <ul className="max-h-64 overflow-y-auto text-xs">
          {links.map((link) => (
            <li key={link.url}>
              <PullRequestLink
                link={link}
                status={linkedPullRequestSnapshotStatus(link)}
                showNumber
                description={link.snapshot?.title || link.repository}
                onOpen={(event) => {
                  onOpen(event);
                  setOpen(false);
                }}
              />
            </li>
          ))}
        </ul>
      </PopoverPopup>
    </Popover>
  );
}

function ProjectThreadPullRequests({
  links,
  onOpen,
}: {
  links: PullRequests;
  onOpen: OpenPullRequest;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [count, setCount] = useState(links.length);
  useLayoutEffect(() => {
    const row = rowRef.current;
    const strip = measureRef.current;
    if (!row || !strip) return;
    const measure = () => {
      const available = row.getBoundingClientRect().width;
      const start = strip.getBoundingClientRect().left;
      const last = strip.children[links.length - 1]!;
      if (last.getBoundingClientRect().right - start <= available) {
        setCount(links.length);
        return;
      }
      // The trigger replaces the first hidden link, including its leading gap.
      const moreWidth = strip.lastElementChild!.getBoundingClientRect().width;
      let shown = 0;
      while (
        shown < links.length - 1 &&
        strip.children[shown + 1]!.getBoundingClientRect().left - start + moreWidth <= available
      ) {
        shown++;
      }
      setCount(shown);
    };
    measure();
    return observeResize([row, strip], measure);
  }, [links]);

  return (
    <div
      ref={rowRef}
      className="relative flex min-w-0 flex-1 items-center gap-2 overflow-clip whitespace-nowrap tabular-nums"
    >
      {/* Keep the natural widths measurable as links move into the popover. */}
      <div ref={measureRef} aria-hidden className="invisible absolute flex w-max gap-2">
        {links.map((link) => (
          <span key={link.url} className="inline-flex items-center gap-1">
            <span className="size-3" />#{link.number}
          </span>
        ))}
        <span>{links.length} more</span>
      </div>
      {links.slice(0, count).map((link) => (
        <PullRequestLink
          key={link.url}
          link={link}
          status={linkedPullRequestSnapshotStatus(link)}
          showNumber
          onOpen={onOpen}
        />
      ))}
      {count < links.length && <MorePullRequests links={links.slice(count)} onOpen={onOpen} />}
    </div>
  );
}

export function CompactThreadPullRequest({
  thread,
  leaseLiveStatus,
  onOpen,
}: {
  thread: SidebarThreadSummary;
  leaseLiveStatus: boolean;
  onOpen: OpenPullRequest;
}) {
  const supportsLinks = useSupportsMultiplePullRequests(thread.environmentId);
  const status = useLinkedThreadPullRequest(
    thread.environmentId,
    thread.linkedPullRequest,
    leaseLiveStatus,
    thread.pullRequests,
    thread.branchPullRequest,
  );
  const link =
    status?.pr ?? (supportsLinks ? resolveThreadCurrentPullRequestLink(thread.pullRequests) : null);
  return link ? (
    <PullRequestLink link={link} status={status} showNumber={false} onOpen={onOpen} />
  ) : null;
}
