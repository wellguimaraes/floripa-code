import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import { ProviderDriverKind, type ServerProvider } from "@t3tools/contracts";
import {
  resolveThreadCurrentPullRequestLink,
  visibleThreadPullRequests,
} from "@t3tools/shared/threadPullRequests";
import type { MouseEventHandler } from "react";
import { useSupportsMultiplePullRequests } from "../../hooks/useSupportsMultiplePullRequests";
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
  onOpen,
}: {
  link: { number: number; url: string };
  status: LinkedThreadPullRequestStatus | null;
  showNumber: boolean;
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
              indicator?.colorClass ?? "text-muted-foreground",
            )}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={onOpen}
          />
        }
      >
        <Icon aria-hidden className="size-3" />
        {showNumber && <span>#{link.number}</span>}
      </TooltipTrigger>
      <TooltipPopup side="top">
        {indicator ? <PrStatusTooltipContent status={indicator} /> : label}
      </TooltipPopup>
    </Tooltip>
  );
}

export function ProjectThreadPullRequests({
  links,
  onOpen,
}: {
  links: SidebarThreadSummary["pullRequests"];
  onOpen: OpenPullRequest;
}) {
  const visible = visibleThreadPullRequests(links);
  if (visible.length === 0) return null;
  return (
    <div className="flex min-w-0 items-center gap-2 overflow-x-auto [scrollbar-width:none]">
      {visible.map((link) => (
        <PullRequestLink
          key={link.url}
          link={link}
          status={linkedPullRequestSnapshotStatus(link)}
          showNumber
          onOpen={onOpen}
        />
      ))}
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
