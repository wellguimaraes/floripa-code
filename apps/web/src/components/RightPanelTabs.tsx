import { pullRequestHostOf, type SourceControlProviderKind } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { readThreadShell, useProjects, useServerConfigs, useThreadShells } from "~/state/entities";
import {
  threadPullRequestKeysEqual,
  visibleThreadPullRequests,
} from "@t3tools/shared/threadPullRequests";
import type {
  ContextMenuItem,
  EnvironmentId,
  PreviewSessionSnapshot,
  ProjectId,
  PullRequestState,
  ResolvedKeybindingsConfig,
  ScopedThreadRef,
  ThreadPullRequestLink,
} from "@t3tools/contracts";
import { getTerminalLabel } from "@t3tools/shared/terminalLabels";
import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToFirstScrollableAncestor, restrictToHorizontalAxis } from "@dnd-kit/modifiers";
import { horizontalListSortingStrategy, SortableContext, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Smartphone,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileDiff,
  Files,
  Globe2,
  Plus,
  TerminalSquare,
  X,
} from "lucide-react";
import { Volume2, VolumeOff } from "lucide";
import {
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";

import { isElectron } from "~/env";
import type { DesktopPreviewOverlay } from "~/previewStateStore";
import {
  DEVICE_SURFACE_ENABLED,
  RIGHT_PANEL_SHOWN_SURFACE_TYPES,
  rightPanelSurfaceType,
  type RightPanelSurface,
  type RightPanelSurfaceType,
} from "~/rightPanelStore";
import { cn } from "~/lib/utils";
import { resolveShortcutCommand, type ShortcutMatchContext } from "~/keybindings";
import { showContextMenuFallback } from "~/contextMenuFallback";
import { readLocalApi } from "~/localApi";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "~/components/ui/button";
import { MorphIcon } from "~/components/MorphIcon";
import { AndroidIcon, AppleIcon } from "~/components/Icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { Kbd } from "~/components/ui/kbd";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuShortcut,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "~/components/ui/menu";
import { useBrowserDefaults } from "~/browser/browserDefaults";
import { ScrollArea } from "~/components/ui/scroll-area";
import { faviconUrlForOrigin } from "~/lib/favicon";
import { useTheme } from "~/hooks/useTheme";
import { useDeviceState } from "~/state/device";
import type { PreviewPanelInlineSize } from "~/hooks/usePreviewPanelInlineSize";
import {
  newestPullRequestSummary,
  pullRequestEnvironment,
  useSharedPullRequestSummary,
} from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";

import { DeviceRepairInputButton } from "./device/DeviceRepairInputButton";
import { BrowserLauncher } from "./preview/BrowserLauncher";
import { PreviewPanelShell, type PreviewPanelMode } from "./preview/PreviewPanelShell";
import { FaviconImage } from "./preview/PreviewFaviconIcon";
import { previewBridge } from "./preview/previewBridge";
import { PierreEntryIcon } from "./chat/PierreEntryIcon";
import { resolvePullRequestState } from "./pullRequest/pullRequestPresentation";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { observeResize } from "~/lib/observeResize";

interface RightPanelTabsProps {
  mode: PreviewPanelMode;
  /** In a floating frame (the world's chat) rather than under the window's title bar. */
  floating?: boolean;
  maximized?: boolean;
  open?: boolean;
  keybindings: ResolvedKeybindingsConfig;
  getShortcutContext: () => ShortcutMatchContext;
  /** Forwarded to PreviewPanelShell so this surface persists its own width. */
  widthStorageKey?: string;
  /** Forwarded to PreviewPanelShell as the initial width before a user resize. */
  defaultWidth?: number;
  inlineSize?: PreviewPanelInlineSize;
  layoutControls?: ReactNode;
  surfaces: readonly RightPanelSurface[];
  /**
   * The type the panel shows. Its surfaces are the tabs; the rest stay behind
   * the type rail. Null shows every surface, as the pull-request page does.
   */
  activeType?: RightPanelSurfaceType | null;
  /** Renders the type rail beside the content; omit for a single-type panel. */
  onActivateType?: (type: RightPanelSurfaceType) => void;
  /** Fallback environment for surfaces that do not carry their own. */
  environmentId: EnvironmentId | null;
  /** The thread beside the panel, whose linked pull requests a pull-request tab's menu acts on. */
  threadRef?: ScopedThreadRef | null;
  /** Dev server URLs from the project's scripts, listed by the browser launcher. */
  configuredPreviewUrls?: ReadonlyArray<string> | undefined;
  activeSurfaceId: string | null;
  pendingSurfaceIds: ReadonlySet<string>;
  previewSessions: Readonly<Record<string, PreviewSessionSnapshot>>;
  desktopByTabId: Readonly<Record<string, DesktopPreviewOverlay>>;
  /**
   * Maps a server session tab id to the desktop runtime tab id the Electron
   * preview manager is keyed by. Session ids are only unique within one server
   * process, so desktop operations must not be addressed with them.
   */
  previewRuntimeTabId?: ((tabId: string) => string) | undefined;
  terminalLabelsById: ReadonlyMap<string, string>;
  /** Whether each terminal started with a command runs it again after a restart; absent for plain shells. */
  terminalRestartOnRestoreById?: ReadonlyMap<string, boolean>;
  onSetTerminalRestartOnRestore?: (terminalId: string, restartOnRestore: boolean) => void;
  /** With both, a split terminal tab shows each of its terminals as a button of its own. */
  onActivateTerminal?: (terminalId: string) => void;
  /** `anchor` is the clicked close button, for a confirmation to open beside it. */
  onCloseTerminal?: (terminalId: string, anchor: Element) => void;
  onActivate: (surface: RightPanelSurface) => void;
  onRenameDevice?: (surfaceId: string, title: string) => void;
  /** `anchor` is the clicked close button, for a confirmation to open beside it. */
  onCloseSurface: (surface: RightPanelSurface, anchor?: Element) => void;
  onCloseOtherSurfaces: (surface: RightPanelSurface) => void;
  onCloseSurfacesToRight: (surface: RightPanelSurface) => void;
  onCloseAllSurfaces: () => void;
  /** Tabs are draggable only when the owner can persist the new order. */
  onMoveSurface?: (surfaceId: string, toIndex: number) => void;
  onCopyFilePath: (relativePath: string) => void;
  /** Opens a new browser tab beside a browser surface, copying its page and settings. */
  onDuplicateBrowser?: (surface: RightPanelSurface) => void;
  onAddBrowser: () => void;
  /**
   * Separate from `onAddBrowser` on purpose: that one is passed directly as a
   * DOM click handler, and a `(profileId?: string)` signature would silently
   * accept the MouseEvent as a profile id.
   */
  onAddBrowserInProfile: (profileId: string) => void;
  onAddTerminal: () => void;
  onAddDiff: () => void;
  onAddFiles: () => void;
  onAddPullRequest: () => void;
  onAddPullRequests: () => void;
  onAddDevice: () => void;
  browserAvailable: boolean;
  terminalAvailable: boolean;
  diffAvailable: boolean;
  filesAvailable: boolean;
  pullRequestAvailable: boolean;
  pullRequestsAvailable: boolean;
  deviceAvailable: boolean;
  neverAvailable?: readonly RightPanelSurfaceType[];
  /** The checkout has uncommitted changes, which tints the rail's Diff type. */
  diffHasChanges?: boolean;
  pullRequestStatusSeeds?: Readonly<Record<string, PullRequestTabStatusSeed>>;
  /** Some of the thread's pull requests build on each other, which the All PRs list shows. */
  hasStackedPullRequests?: boolean;
  /** A terminal below the content, shared by every tab of the type. */
  terminalDrawer?: ReactNode;
  children: ReactNode;
}

export interface PullRequestTabStatus {
  projectId: string;
  repository: string;
  number: number;
  state: PullRequestState;
  isDraft: boolean;
}

export type PullRequestTabStatusSeed = Pick<PullRequestTabStatus, "state" | "isDraft">;

export function shouldOpenDefaultBrowserProfileFromMenuClick(
  pointerType: string | undefined,
): boolean {
  return pointerType !== "touch";
}

const SURFACE_DISABLED_REASONS = {
  browser: "Browser previews are only available in the Floripa Code desktop app.",
  terminal: "Terminal surfaces are only available from a project thread.",
  files: "Files are only available when a project is open.",
  diff: "Diff is only available for server threads in Git repositories.",
  pullRequest: "This thread's branch has no pull request yet.",
  pullRequests: "No linked pull requests are available for this thread.",
  device: "Devices are only available from a thread.",
} as const;

/** Overlays that must win over the launcher's letter shortcuts. */
const LAUNCHER_SHORTCUT_BLOCKING_LAYERS = [
  '[data-slot="dialog-popup"]',
  '[data-slot="alert-dialog-popup"]',
  '[data-slot="command-dialog-popup"]',
  '[data-slot="menu-popup"]',
  '[data-slot="select-popup"]',
  '[data-slot="popover-popup"]',
  '[data-slot="combobox-popup"]',
  '[data-slot="autocomplete-popup"]',
].join(",");

/** One-line unavailability hints for the empty-state rows. */
const SURFACE_UNAVAILABLE_HINTS = {
  browser: "Only available in the desktop app.",
  terminal: "Available when a project is open.",
  files: "Available when a project is open.",
  diff: "Available for Git repositories.",
  pullRequest: "No pull request on this branch yet.",
  pullRequests: "No linked pull requests available.",
  device: "Available from a thread.",
} as const;

type PullRequestTabMenuAction = "pr-copy-link" | "pr-open" | "pr-watch" | "pr-unlink";

type TabContextMenuAction =
  | "rename"
  | "copy-path"
  | "duplicate"
  | "toggle-mute"
  | "toggle-restart-on-restore"
  | PullRequestTabMenuAction
  | "close"
  | "close-others"
  | "close-to-right"
  | "close-all";

const TAB_SCROLL_EDGE_TOLERANCE = 1;
const TAB_DRAG_MODIFIERS = [restrictToHorizontalAxis, restrictToFirstScrollableAncestor];

function tabScrollViewport(root: HTMLDivElement | null): HTMLDivElement | null {
  return root?.querySelector<HTMLDivElement>('[data-slot="scroll-area-viewport"]') ?? null;
}

/**
 * Desktop preview tab backing a surface, or null for non-preview surfaces, the
 * "new browser tab" placeholder, and the web build where no desktop tab exists.
 */
function previewTabIdOf(
  surface: RightPanelSurface,
  sessions: Readonly<Record<string, PreviewSessionSnapshot>>,
): string | null {
  if (surface.kind !== "preview" || !surface.resourceId) return null;
  return sessions[surface.resourceId]?.tabId ?? null;
}

/**
 * Label and enabled state for a preview tab's mute menu entry.
 * Stays disabled until desktop overlay state arrives: a server session id can
 * resolve while the preview manager's createTab is still in flight, and muting
 * then fails with a PreviewTabNotFoundError nothing surfaces to the user.
 */
export function tabMuteMenuItem(input: {
  overlay: DesktopPreviewOverlay | null;
  canResolveRuntimeTabId: boolean;
}): { label: string; disabled: boolean } {
  const muted = input.overlay?.audioMuted ?? false;
  return {
    label: muted ? "Unmute tab" : "Mute tab",
    disabled: input.overlay === null || !input.canResolveRuntimeTabId,
  };
}

type TabAudioState = "none" | "audible" | "muted";

/**
 * A muted tab that is not making sound shows nothing: mute is armed silently,
 * and the indicator only appears once there is audio to speak of.
 */
function tabAudioState(overlay: DesktopPreviewOverlay | null): TabAudioState {
  if (!overlay?.audible) return "none";
  return overlay.audioMuted ? "muted" : "audible";
}

type SurfaceShortcutEvent = Pick<
  KeyboardEvent,
  "altKey" | "ctrlKey" | "defaultPrevented" | "isComposing" | "key" | "metaKey"
>;

export function surfaceShortcutActionForKey<
  const Action extends { available: boolean; shortcut: string },
>(actions: readonly Action[], event: SurfaceShortcutEvent): Action | null {
  if (event.defaultPrevented || event.isComposing) return null;
  if (event.metaKey || event.ctrlKey || event.altKey) return null;
  return (
    actions.find(
      (action) => action.available && action.shortcut.toLowerCase() === event.key.toLowerCase(),
    ) ?? null
  );
}

/**
 * A focused editable is a typing context whether or not it has text yet: an
 * empty chat composer at rest is still where the user's next keystrokes are
 * meant to land, and claiming launcher letters from it would redirect prompts
 * into whatever surface opens. The `:not` clause lets `closest` see past
 * non-editable islands (`contenteditable="false"`) to an editable host around
 * them, matching ComposerPendingUserInputPanel's typing guard.
 */
export function surfaceShortcutTargetsTypingContext(
  target: { closest(selectors: string): unknown } | null,
): boolean {
  return (
    target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])') !=
    null
  );
}

function DisabledReasonTooltip(props: { reason: string; trigger: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={props.trigger} />
      <TooltipPopup side="top">{props.reason}</TooltipPopup>
    </Tooltip>
  );
}

function SurfaceMenuItem(props: {
  available: boolean;
  disabledReason?: string;
  shortcut: string;
  onClick: () => void;
  children: ReactNode;
}) {
  const item = (
    <MenuItem
      className={!props.available ? "data-disabled:pointer-events-auto" : undefined}
      onClick={props.onClick}
      disabled={!props.available}
      aria-keyshortcuts={props.shortcut}
    >
      {props.children}
      <MenuShortcut>{props.shortcut}</MenuShortcut>
    </MenuItem>
  );
  if (props.available || !props.disabledReason) return item;
  return <DisabledReasonTooltip reason={props.disabledReason} trigger={item} />;
}

/**
 * List launcher shown when the right panel has no surfaces. Keyboard-first
 * without palette chrome: a surface's letter opens it directly from anywhere
 * outside a typing context, and arrows plus Enter work while the launcher is
 * focused. The highlight only appears on hover or arrow use. Unavailable
 * surfaces stay visible with a one-line reason.
 */
function RightPanelEmptyState(props: {
  onAddBrowser: () => void;
  onAddBrowserInProfile: (profileId: string) => void;
  browserProfiles: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  onAddTerminal: () => void;
  onAddDiff: () => void;
  onAddFiles: () => void;
  onAddPullRequest: () => void;
  onAddPullRequests: () => void;
  onAddDevice: () => void;
  browserAvailable: boolean;
  terminalAvailable: boolean;
  diffAvailable: boolean;
  filesAvailable: boolean;
  pullRequestAvailable: boolean;
  pullRequestsAvailable: boolean;
  deviceAvailable: boolean;
}) {
  // -1 means no highlight: it only appears on hover or arrow use.
  const [highlight, setHighlight] = useState(-1);

  const actions = [
    {
      label: "Browser",
      icon: Globe2,
      shortcut: "B",
      available: props.browserAvailable,
      disabledReason: SURFACE_UNAVAILABLE_HINTS.browser,
      onClick: props.onAddBrowser,
    },
    {
      label: "Terminal",
      icon: TerminalSquare,
      shortcut: "T",
      available: props.terminalAvailable,
      disabledReason: SURFACE_UNAVAILABLE_HINTS.terminal,
      onClick: props.onAddTerminal,
    },
    {
      label: "Files",
      icon: Files,
      shortcut: "F",
      available: props.filesAvailable,
      disabledReason: SURFACE_UNAVAILABLE_HINTS.files,
      onClick: props.onAddFiles,
    },
    {
      label: "Diff",
      icon: FileDiff,
      shortcut: "D",
      available: props.diffAvailable,
      disabledReason: SURFACE_UNAVAILABLE_HINTS.diff,
      onClick: props.onAddDiff,
    },
    {
      label: "Pull request",
      icon: PullRequestGlyph.pullRequest,
      shortcut: "P",
      available: props.pullRequestAvailable,
      disabledReason: SURFACE_UNAVAILABLE_HINTS.pullRequest,
      onClick: props.onAddPullRequest,
    },
    {
      label: "Linked pull requests",
      icon: PullRequestGlyph.link,
      shortcut: "L",
      available: props.pullRequestsAvailable,
      disabledReason: SURFACE_UNAVAILABLE_HINTS.pullRequests,
      onClick: props.onAddPullRequests,
    },
    ...(DEVICE_SURFACE_ENABLED
      ? [
          {
            label: "Device",
            description: "Watch an iOS Simulator or Android Emulator.",
            icon: Smartphone,
            shortcut: "M",
            available: props.deviceAvailable,
            disabledReason: SURFACE_UNAVAILABLE_HINTS.device,
            onClick: props.onAddDevice,
          } as const,
        ]
      : []),
  ] as const;

  type SurfaceAction = (typeof actions)[number];

  const availableActions = actions.filter((action) => action.available);
  const highlightIndex =
    availableActions.length === 0 ? -1 : Math.min(highlight, availableActions.length - 1);

  // Letter shortcuts work while the launcher is visible, not only while it
  // is focused; focus moves around too easily (stray clicks) to carry them.
  // Capture phase so app-level key handlers cannot swallow the event first;
  // typing contexts and already-handled events are left alone.
  const shortcutActionsRef = useRef(availableActions);
  useEffect(() => {
    shortcutActionsRef.current = availableActions;
  });
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const action = surfaceShortcutActionForKey(shortcutActionsRef.current, event);
      if (!action) return;
      if (document.querySelector(LAUNCHER_SHORTCUT_BLOCKING_LAYERS)) return;
      // The composed path starts at the real target, which may sit inside a shadow root.
      const target = event.composedPath()[0] ?? event.target;
      if (target instanceof Element && surfaceShortcutTargetsTypingContext(target)) return;
      event.preventDefault();
      event.stopPropagation();
      action.onClick();
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, []);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (availableActions.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowRight") {
      event.preventDefault();
      setHighlight((highlightIndex + 1) % availableActions.length);
      return;
    }
    if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
      event.preventDefault();
      setHighlight(
        highlightIndex === -1
          ? availableActions.length - 1
          : (highlightIndex - 1 + availableActions.length) % availableActions.length,
      );
      return;
    }
    if (event.key === "Enter") {
      // Only activate the highlight when the launcher itself has focus.
      if (event.target !== event.currentTarget) return;
      const action = availableActions[highlightIndex];
      if (!action) return;
      event.preventDefault();
      action.onClick();
    }
  };

  // Stable identity so React only runs this callback ref on mount/unmount;
  // an inline arrow would re-attach and re-focus on every render.
  const focusOnMount = useCallback((node: HTMLDivElement | null) => {
    node?.focus();
  }, []);

  const isHighlighted = (action: SurfaceAction) =>
    highlightIndex !== -1 && availableActions[highlightIndex] === action;

  const actionIcon = (action: SurfaceAction, iconClassName = "size-4") => {
    const Icon = action.icon;
    return (
      <span className="relative inline-flex shrink-0">
        <Icon className={iconClassName} />
      </span>
    );
  };

  return (
    <div
      ref={focusOnMount}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      aria-label="Open a surface"
      data-surface-launcher-keys={availableActions.map((action) => action.shortcut).join("")}
      className={cn(
        "scrollbar-gutter-both flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 outline-none",
        // The panel topbar sits above this container; matching bottom padding
        // keeps the list centered against the full panel, not the leftover.
        "pb-(--workspace-topbar-height)",
      )}
    >
      <div className="w-full max-w-xs py-6">
        <h3 className="mb-3 text-center font-medium text-foreground text-sm">Open a surface</h3>
        <div className="flex flex-col gap-0.5">
          {actions.map((action) =>
            action.available ? (
              // The row is itself a button, so the profile chooser sits beside
              // it in a wrapper rather than inside it. Hover lives on the
              // wrapper: the chooser overlays the row, and a pointer moving
              // onto it must not read as leaving the row.
              <div
                key={action.label}
                className="group relative"
                onMouseEnter={() => setHighlight(availableActions.indexOf(action))}
                onMouseLeave={() =>
                  setHighlight((current) =>
                    current === availableActions.indexOf(action) ? -1 : current,
                  )
                }
              >
                <button
                  type="button"
                  onClick={action.onClick}
                  className={cn(
                    "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-2.5 text-left text-sm transition-colors group-hover:bg-accent/60",
                    isHighlighted(action) && "bg-accent/60",
                  )}
                >
                  {actionIcon(action, "size-4")}
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate",
                      action.label === "Browser" && props.browserProfiles.length > 1 && "pr-7",
                    )}
                  >
                    {action.label}
                  </span>
                  <Kbd>{action.shortcut}</Kbd>
                </button>
                {/*
                  Same choice the tab bar's "+" menu offers: the row opens the
                  default profile, the chevron picks another. Only worth showing
                  once there is something to choose between.
                */}
                {action.label === "Browser" && props.browserProfiles.length > 1 ? (
                  <Menu>
                    <MenuTrigger
                      render={
                        <Button
                          aria-label="Open browser in a profile"
                          className="absolute top-1/2 right-8 -translate-y-1/2"
                          size="icon-xs"
                          variant="ghost-muted"
                        />
                      }
                    >
                      <ChevronDown className="size-3.5" />
                    </MenuTrigger>
                    <MenuPopup align="end" side="bottom" sideOffset={6} className="max-w-56">
                      {props.browserProfiles.map((profile) => (
                        <MenuItem
                          key={profile.id}
                          onClick={() => props.onAddBrowserInProfile(profile.id)}
                        >
                          <span className="min-w-0 truncate">{profile.name}</span>
                        </MenuItem>
                      ))}
                    </MenuPopup>
                  </Menu>
                ) : null}
              </div>
            ) : (
              <DisabledReasonTooltip
                key={action.label}
                reason={action.disabledReason}
                trigger={
                  <div
                    tabIndex={0}
                    aria-disabled="true"
                    className="flex h-8 w-full cursor-default items-center gap-2.5 rounded-(--control-radius) px-2.5 text-left text-sm opacity-50"
                  >
                    {actionIcon(action, "size-4")}
                    <span className="min-w-0 flex-1 truncate">{action.label}</span>
                    <Kbd>{action.shortcut}</Kbd>
                  </div>
                }
              />
            ),
          )}
        </div>
      </div>
    </div>
  );
}

function surfaceTitle(
  surface: RightPanelSurface,
  sessions: Readonly<Record<string, PreviewSessionSnapshot>>,
  terminalLabelsById: ReadonlyMap<string, string>,
): string {
  switch (surface.kind) {
    case "diff":
      return "Diff";
    case "files":
      return "Files";
    case "file":
      return surface.relativePath.slice(
        Math.max(surface.relativePath.lastIndexOf("/"), surface.relativePath.lastIndexOf("\\")) + 1,
      );
    case "terminal":
      return (
        terminalLabelsById.get(surface.activeTerminalId) ??
        getTerminalLabel(surface.activeTerminalId)
      );
    case "pull-request":
      return `#${surface.number}`;
    case "pull-requests":
      return "All PRs";
    case "device":
      return surface.title ?? surface.target?.name ?? "Device";
    case "preview": {
      const snapshot = surface.resourceId ? sessions[surface.resourceId] : null;
      if (!snapshot || snapshot.navStatus._tag === "Idle") return "Browser";
      if (snapshot.navStatus.title.trim().length > 0) return snapshot.navStatus.title;
      try {
        return new URL(snapshot.navStatus.url).host || "Browser";
      } catch {
        return "Browser";
      }
    }
  }
}

function PreviewFavicon({ capturedUrl, url }: { capturedUrl: string | null; url: string | null }) {
  const publicProviderUrl = faviconUrlForOrigin(url, 32);
  return (
    <FaviconImage
      sources={[capturedUrl, publicProviderUrl]}
      fallback={<Globe2 className="size-3 shrink-0" />}
      className="size-3 shrink-0 rounded-sm object-contain"
    />
  );
}

function sameOrigin(left: string, right: string): boolean {
  try {
    return new URL(left).origin === new URL(right).origin;
  } catch {
    return false;
  }
}

function SurfaceIcon({
  surface,
  sessions,
  desktopByTabId,
  theme,
  environmentId,
  pullRequestStatusSeeds,
}: {
  surface: RightPanelSurface;
  sessions: Readonly<Record<string, PreviewSessionSnapshot>>;
  desktopByTabId: Readonly<Record<string, DesktopPreviewOverlay>>;
  theme: "light" | "dark";
  environmentId: EnvironmentId | null;
  pullRequestStatusSeeds: Readonly<Record<string, PullRequestTabStatusSeed>> | undefined;
}) {
  switch (surface.kind) {
    case "preview": {
      const snapshot = surface.resourceId ? sessions[surface.resourceId] : null;
      const url = !snapshot || snapshot.navStatus._tag === "Idle" ? null : snapshot.navStatus.url;
      const favicon = snapshot ? (desktopByTabId[snapshot.tabId]?.favicon ?? null) : null;
      const capturedUrl =
        favicon && url && sameOrigin(favicon.pageUrl, url) ? favicon.dataUrl : null;
      return <PreviewFavicon capturedUrl={capturedUrl} url={url} />;
    }
    case "diff":
      return <FileDiff className="size-3 shrink-0" />;
    case "files":
      return <Files className="size-3 shrink-0" />;
    case "file":
      return (
        <PierreEntryIcon
          pathValue={surface.relativePath}
          kind="file"
          theme={theme}
          className="size-3"
        />
      );
    case "terminal":
      return <TerminalSquare className="size-3 shrink-0" />;
    case "pull-request":
      return (
        <PullRequestSurfaceIcon
          surface={surface}
          environmentId={environmentId}
          seed={pullRequestStatusSeeds?.[surface.id]}
        />
      );
    case "pull-requests":
      return <PullRequestGlyph.link className="size-3 shrink-0" />;
    case "device":
      return surface.target?.platform === "ios" ? (
        <AppleIcon className="size-3 shrink-0" />
      ) : surface.target?.platform === "android" ? (
        <AndroidIcon className="size-3 shrink-0" />
      ) : (
        <Smartphone className="size-3 shrink-0" />
      );
  }
}

/**
 * The linked pull requests panel's row menu, for a pull-request tab. A tab whose pull request
 * is not linked to the thread still has a link to copy and open.
 */
export function pullRequestTabMenuItems(input: {
  url: string | null;
  link: Pick<ThreadPullRequestLink, "source" | "snapshot" | "watch"> | null;
  supportsWatch: boolean;
}): ContextMenuItem<PullRequestTabMenuAction>[] {
  const items: ContextMenuItem<PullRequestTabMenuAction>[] = [];
  if (input.url !== null) {
    items.push(
      { id: "pr-copy-link", label: "Copy link", icon: "link" },
      { id: "pr-open", label: "Open in browser", icon: "arrow-up-right" },
    );
  }
  const link = input.link;
  if (link === null) return items;
  const open = link.snapshot === null || link.snapshot.state === "open";
  if (input.supportsWatch && open) {
    const watching = link.watch !== undefined;
    items.push({
      id: "pr-watch",
      label: watching ? "Stop watching" : "Watch for changes",
      icon: watching ? "eye-off" : "eye",
    });
  }
  items.push({
    id: "pr-unlink",
    label: link.source === "stack" ? "Dismiss from thread" : "Unlink from thread",
    icon: "unlink",
  });
  return items;
}

/** The thread's own link for a pull-request tab, so its menu can unlink or watch it. */
function threadLinkForPullRequestTab(
  threadRef: ScopedThreadRef | null | undefined,
  surface: Extract<RightPanelSurface, { kind: "pull-request" }>,
): ThreadPullRequestLink | null {
  if (!threadRef) return null;
  if (surface.environmentId !== undefined && surface.environmentId !== threadRef.environmentId) {
    return null;
  }
  const links = visibleThreadPullRequests(readThreadShell(threadRef)?.pullRequests ?? []);
  return (
    links.find(
      (link) =>
        link.repository === surface.repository &&
        link.number === surface.number &&
        (surface.host === undefined || link.host === surface.host),
    ) ?? null
  );
}

export function resolvePullRequestTabLink(
  threads: readonly Pick<EnvironmentThreadShell, "environmentId" | "pullRequests">[],
  environmentId: EnvironmentId | null,
  host: string | null,
  reference: { repository: string; number: number },
) {
  if (environmentId === null || host === null) return undefined;
  let newest: EnvironmentThreadShell["pullRequests"][number] | undefined;
  for (const thread of threads) {
    if (thread.environmentId !== environmentId) continue;
    for (const link of visibleThreadPullRequests(thread.pullRequests)) {
      if (
        !threadPullRequestKeysEqual(link, {
          host,
          repository: reference.repository,
          number: reference.number,
        })
      )
        continue;
      if (
        newest === undefined ||
        (link.snapshot?.syncedAt ?? "") > (newest.snapshot?.syncedAt ?? "")
      )
        newest = link;
    }
  }
  return newest;
}

function PullRequestSurfaceIcon({
  surface,
  environmentId,
  seed,
}: {
  surface: Extract<RightPanelSurface, { kind: "pull-request" }>;
  environmentId: EnvironmentId | null;
  seed: PullRequestTabStatusSeed | undefined;
}) {
  const resolvedEnvironmentId =
    (surface.environmentId as EnvironmentId | undefined) ?? environmentId;
  const projects = useProjects();
  const threads = useThreadShells();
  const project = projects.find(
    (entry) => entry.environmentId === resolvedEnvironmentId && entry.id === surface.projectId,
  );
  const identity = project?.repositoryIdentity;
  const host =
    surface.host ??
    (identity?.provider
      ? pullRequestHostOf(identity, identity.provider as SourceControlProviderKind)
      : null);
  const configs = useServerConfigs();
  const capabilities =
    resolvedEnvironmentId === null
      ? undefined
      : configs.get(resolvedEnvironmentId)?.environment.capabilities;
  const linkedSnapshot =
    capabilities?.threadPullRequests === true
      ? (resolvePullRequestTabLink(threads, resolvedEnvironmentId, host, surface)?.snapshot ?? null)
      : null;
  const detail = useEnvironmentQuery(
    resolvedEnvironmentId === null || capabilities?.pullRequests !== true || linkedSnapshot !== null
      ? null
      : pullRequestEnvironment.detail({
          environmentId: resolvedEnvironmentId,
          input: {
            projectId: surface.projectId as ProjectId,
            ...(capabilities?.threadPullRequests === true && surface.host !== undefined
              ? { host: surface.host }
              : {}),
            repository: surface.repository,
            number: surface.number,
          },
        }),
  ).data;
  const reference = useMemo(
    () => ({
      projectId: surface.projectId as ProjectId,
      repository: surface.repository,
      number: surface.number,
    }),
    [surface.projectId, surface.repository, surface.number],
  );
  const sharedSummary = useSharedPullRequestSummary(resolvedEnvironmentId, reference, null);
  // The compact tab intentionally shows lifecycle and draft state only. Conflict warnings have
  // their own presentation on surfaces that have mergeability, while this tab stays stable as
  // detail data arrives.
  const status = linkedSnapshot ?? newestPullRequestSummary(detail, sharedSummary) ?? seed ?? null;
  if (status === null) {
    return <PullRequestGlyph.pullRequest className="size-3 shrink-0 text-muted-foreground" />;
  }
  const presentation = resolvePullRequestState({
    state: status.state,
    isDraft: status.isDraft ?? detail?.isDraft ?? seed?.isDraft ?? false,
  });
  return <presentation.Icon className={cn("size-3 shrink-0", presentation.toneClassName)} />;
}

/**
 * Lets its tabs be dragged into a new order. Neighbours slide aside while dragging,
 * and the order commits on drop.
 */
function SortableTabList(props: {
  surfaces: readonly RightPanelSurface[];
  onMove: ((surfaceId: string, toIndex: number) => void) | undefined;
  children: ReactNode;
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const surfaceIds = useMemo(() => props.surfaces.map((surface) => surface.id), [props.surfaces]);
  const { onMove, surfaces } = props;
  const handleDragEnd = useCallback(
    ({ active, over }: DragEndEvent) => {
      if (!over || active.id === over.id) return;
      const toIndex = surfaces.findIndex((surface) => surface.id === over.id);
      if (toIndex >= 0) onMove?.(String(active.id), toIndex);
    },
    [onMove, surfaces],
  );
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={TAB_DRAG_MODIFIERS}
      onDragEnd={handleDragEnd}
    >
      <SortableContext items={surfaceIds} strategy={horizontalListSortingStrategy}>
        {props.children}
      </SortableContext>
    </DndContext>
  );
}

function SortableTab({
  surfaceId,
  disabled,
  className,
  ...props
}: ComponentProps<"div"> & { surfaceId: string; disabled: boolean }) {
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: surfaceId,
    disabled,
  });
  return (
    <div
      {...props}
      {...listeners}
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(className, isDragging && "relative z-10")}
    />
  );
}

/** Which types can start a new surface right now; mirrors the launcher's rows. */
export interface RightPanelTypeAvailability {
  browserAvailable: boolean;
  terminalAvailable: boolean;
  diffAvailable: boolean;
  filesAvailable: boolean;
  pullRequestAvailable: boolean;
  pullRequestsAvailable: boolean;
  deviceAvailable: boolean;
  /** Types that can never apply here, e.g. Diff without a repository: left off the rail, not greyed. */
  neverAvailable?: readonly RightPanelSurfaceType[];
  /** The checkout has uncommitted changes, which tints the rail's Diff type. */
  diffHasChanges?: boolean;
}

const SURFACE_TYPE_META = {
  preview: { label: "Browser", icon: Globe2, reason: SURFACE_UNAVAILABLE_HINTS.browser },
  terminal: { label: "Terminal", icon: TerminalSquare, reason: SURFACE_UNAVAILABLE_HINTS.terminal },
  "pull-request": {
    label: "Pull requests",
    icon: PullRequestGlyph.pullRequest,
    reason: SURFACE_UNAVAILABLE_HINTS.pullRequest,
  },
  diff: { label: "Diff", icon: FileDiff, reason: SURFACE_UNAVAILABLE_HINTS.diff },
  files: { label: "Files", icon: Files, reason: SURFACE_UNAVAILABLE_HINTS.files },
  device: { label: "Device", icon: Smartphone, reason: SURFACE_UNAVAILABLE_HINTS.device },
} as const satisfies Record<
  RightPanelSurfaceType,
  { label: string; icon: (props: { className?: string }) => ReactNode; reason: string }
>;

export function rightPanelSurfaceTypeLabel(type: RightPanelSurfaceType): string {
  return SURFACE_TYPE_META[type].label;
}

function surfaceTypeAvailable(
  type: RightPanelSurfaceType,
  availability: RightPanelTypeAvailability,
): boolean {
  switch (type) {
    case "preview":
      return availability.browserAvailable;
    case "terminal":
      return availability.terminalAvailable;
    case "pull-request":
      return availability.pullRequestAvailable || availability.pullRequestsAvailable;
    case "diff":
      return availability.diffAvailable;
    case "files":
      return availability.filesAvailable;
    case "device":
      return availability.deviceAvailable;
  }
}

/** The type rail's `w-11`, so a closing panel can settle exactly where the rail takes over. */
export const RIGHT_PANEL_TYPE_RAIL_WIDTH = "2.75rem";

/**
 * The column of surface types beside the panel. Each type shows how many tabs
 * it holds; picking one shows its tabs, and picking it again hides the panel.
 * It stays visible while the panel is hidden so any type is one click away.
 */
export function RightPanelTypeRail(
  props: RightPanelTypeAvailability & {
    surfaces: readonly RightPanelSurface[];
    /** Null while the panel is hidden. */
    activeType: RightPanelSurfaceType | null;
    onActivateType: (type: RightPanelSurfaceType) => void;
    className?: string;
  },
) {
  const counts = new Map<RightPanelSurfaceType, number>();
  for (const surface of props.surfaces) {
    // All PRs lists the pull requests rather than being one, so it adds nothing to the count.
    if (surface.kind === "pull-requests") continue;
    const type = rightPanelSurfaceType(surface.kind);
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  return (
    <nav
      aria-label="Surface types"
      className={cn("flex w-11 shrink-0 flex-col items-stretch gap-0.5 py-1", props.className)}
      data-right-panel-type-rail
    >
      {RIGHT_PANEL_SHOWN_SURFACE_TYPES.map((type) => {
        const meta = SURFACE_TYPE_META[type];
        const Icon = meta.icon;
        const count = counts.get(type) ?? 0;
        if (count === 0 && props.neverAvailable?.includes(type)) return null;
        const active = props.activeType === type;
        // The type on screen stays clickable even when unavailable, as that hides the panel.
        const enabled = active || count > 0 || surfaceTypeAvailable(type, props);
        // Diff and Files are always there once picked, so a count would say nothing.
        const shownCount = type === "diff" || type === "files" ? 0 : count;
        // In use reads amber: a type with open tabs, or Diff while the checkout has changes.
        // Files stays plain.
        const inUse =
          type === "diff" ? props.diffHasChanges === true : type !== "files" && count > 0;
        const button = (
          <button
            type="button"
            aria-label={shownCount > 0 ? `${meta.label}, ${shownCount} open` : meta.label}
            aria-pressed={active}
            disabled={!enabled}
            onClick={() => props.onActivateType(type)}
            className={cn(
              "mx-1 flex h-9 cursor-pointer items-center justify-center gap-0.5 rounded-md text-muted-foreground transition-colors",
              // Shaded like the active tab, so the type and its tab read as one selection.
              active
                ? "bg-foreground/10 text-foreground"
                : "hover:bg-foreground/6 hover:text-foreground",
              inUse && "text-warning-foreground hover:bg-warning/12 hover:text-warning-foreground",
              inUse && active && "bg-warning/16",
              !enabled && "cursor-default opacity-40 hover:bg-transparent",
            )}
          >
            <Icon className="size-4 shrink-0" />
            {shownCount > 0 ? (
              <span className="text-3xs tabular-nums leading-none">{shownCount}</span>
            ) : null}
          </button>
        );
        return (
          <Tooltip key={type}>
            <TooltipTrigger render={button} />
            <TooltipPopup side="left">{enabled ? meta.label : meta.reason}</TooltipPopup>
          </Tooltip>
        );
      })}
    </nav>
  );
}

/** A type with no open tabs: says so and offers a new one. */
function RightPanelTypeEmptyState(props: {
  type: RightPanelSurfaceType;
  available: boolean;
  onAdd: () => void;
}) {
  const meta = SURFACE_TYPE_META[props.type];
  const Icon = meta.icon;
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 pb-(--workspace-topbar-height) text-center">
      <Icon className="size-5 text-muted-foreground" />
      <p className="text-muted-foreground text-sm">
        {props.available ? `No ${meta.label.toLowerCase()} open in this worktree.` : meta.reason}
      </p>
      {props.available && props.type !== "pull-request" ? (
        <Button size="sm" variant="outline" onClick={props.onAdd}>
          <Plus />
          New {meta.label.toLowerCase()}
        </Button>
      ) : null}
    </div>
  );
}

export function RightPanelTabs(props: RightPanelTabsProps) {
  const ownsDesktopTitleBar = isElectron && props.mode === "inline" && props.floating !== true;
  // Under the title bar the window's layout controls sit over the panel's top-right corner.
  const reservesTitleBarControls = props.mode === "inline" && props.floating !== true;
  const browserProfiles = useBrowserDefaults().profiles;
  const { resolvedTheme } = useTheme();
  const tabListRef = useRef<HTMLDivElement>(null);
  const addSurfaceTriggerRef = useRef<HTMLButtonElement>(null);
  const [renamingDevice, setRenamingDevice] = useState<string | null>(null);
  const serverConfigs = useServerConfigs();
  const unlinkPullRequest = useAtomCommand(threadEnvironment.unlinkPullRequest, {
    reportFailure: true,
  });
  const watchPullRequest = useAtomCommand(threadEnvironment.watchPullRequest, {
    reportFailure: true,
  });
  const [addSurfaceMenuOpen, setAddSurfaceMenuOpen] = useState(false);
  const [tabScrollState, setTabScrollState] = useState({
    hasOverflow: false,
    canScrollLeft: false,
    canScrollRight: false,
  });

  if (props.open === false && addSurfaceMenuOpen) setAddSurfaceMenuOpen(false);

  const activeType = props.activeType ?? null;
  const visibleSurfaces = useMemo(() => {
    if (activeType === null) return props.surfaces;
    const ofType = props.surfaces.filter(
      // The files tree is the type's backdrop rather than a tab of its own.
      (surface) => rightPanelSurfaceType(surface.kind) === activeType && surface.kind !== "files",
    );
    const list = ofType.find((surface) => surface.kind === "pull-requests");
    if (!list) return ofType;
    // All PRs leads the pull requests, and only earns its tab when the tabs no longer fit, the
    // thread has a stack to show, or it is the one open.
    const rest = ofType.filter((surface) => surface !== list);
    return props.hasStackedPullRequests ||
      tabScrollState.hasOverflow ||
      list.id === props.activeSurfaceId
      ? [list, ...rest]
      : rest;
  }, [
    activeType,
    props.activeSurfaceId,
    props.hasStackedPullRequests,
    props.surfaces,
    tabScrollState.hasOverflow,
  ]);
  const activeTypeAvailable = activeType !== null && surfaceTypeAvailable(activeType, props);
  // Diff is one view per worktree that opens with its type, and Files shows its tree until a
  // file opens, so neither shows tabs then. Browser shows its launcher until a tab opens. A
  // single pull request has no other to switch to.
  const showsBrowserLauncher =
    activeType === "preview" &&
    visibleSurfaces.length === 0 &&
    activeTypeAvailable &&
    props.threadRef != null;
  const showsTabs =
    activeType !== "diff" &&
    !(activeType === "files" && visibleSurfaces.length === 0) &&
    !showsBrowserLauncher &&
    !(activeType === "pull-request" && visibleSurfaces.length <= 1);
  // With no tabs the row has nothing to show, unless it is also the window's title bar or holds
  // the sheet's layout controls.
  const showsTabBar = showsTabs || reservesTitleBarControls || props.layoutControls != null;
  // Pull-request tabs follow the thread, so the reader neither adds nor closes them.
  const tabsFollowThread = activeType === "pull-request";
  const activeDeviceSurface = props.surfaces.find(
    (surface): surface is Extract<RightPanelSurface, { kind: "device" }> =>
      surface.kind === "device" && surface.id === props.activeSurfaceId,
  );
  const canAddToActiveType = activeTypeAvailable && showsTabs && !tabsFollowThread;
  const addToActiveType = () => {
    switch (activeType) {
      case "preview":
        props.onAddBrowser();
        return;
      case "terminal":
        props.onAddTerminal();
        return;
      case "pull-request":
        if (props.pullRequestAvailable) props.onAddPullRequest();
        else props.onAddPullRequests();
        return;
      case "diff":
        props.onAddDiff();
        return;
      case "files":
        props.onAddFiles();
        return;
      case "device":
        props.onAddDevice();
        return;
      case null:
        return;
    }
  };
  const { onMoveSurface } = props;
  // Tabs reorder within their type; the store orders every surface together.
  const moveVisibleSurface = useMemo(
    () =>
      onMoveSurface
        ? (surfaceId: string, toVisibleIndex: number) => {
            const target = visibleSurfaces[toVisibleIndex];
            const toIndex = target
              ? props.surfaces.findIndex((surface) => surface.id === target.id)
              : -1;
            if (toIndex >= 0) onMoveSurface(surfaceId, toIndex);
          }
        : undefined,
    [onMoveSurface, props.surfaces, visibleSurfaces],
  );

  /** A new tab joins the type on screen; with no type yet, the launcher picks one. */
  const addNewSurface = useEffectEvent(() => {
    if (showsBrowserLauncher) {
      props.onAddBrowser();
      return;
    }
    if (canAddToActiveType) {
      addToActiveType();
      return;
    }
    addSurfaceTriggerRef.current?.focus();
    setAddSurfaceMenuOpen(true);
  });
  const onNewSurfaceKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (
      resolveShortcutCommand(event, props.keybindings, {
        context: { ...props.getShortcutContext(), rightPanelOpen: true },
      }) !== "rightPanel.new"
    )
      return;
    if (!addSurfaceMenuOpen && document.querySelector(LAUNCHER_SHORTCUT_BLOCKING_LAYERS)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    addNewSurface();
  });
  useEffect(() => {
    if (props.open === false) return;
    document.addEventListener("keydown", onNewSurfaceKeyDown, true);
    // A focused desktop browser page sends the shortcut back as a menu action.
    const unsubscribe = window.desktopBridge?.onMenuAction((action) => {
      if (action === "rightPanel.new") addNewSurface();
    });
    return () => {
      document.removeEventListener("keydown", onNewSurfaceKeyDown, true);
      unsubscribe?.();
    };
  }, [props.open]);

  const updateTabScrollState = useCallback(() => {
    const viewport = tabScrollViewport(tabListRef.current);
    if (!viewport) return;

    const hasOverflow = viewport.scrollWidth - viewport.clientWidth > TAB_SCROLL_EDGE_TOLERANCE;
    const canScrollLeft = hasOverflow && viewport.scrollLeft > TAB_SCROLL_EDGE_TOLERANCE;
    const canScrollRight =
      hasOverflow &&
      viewport.scrollLeft + viewport.clientWidth < viewport.scrollWidth - TAB_SCROLL_EDGE_TOLERANCE;
    setTabScrollState((current) => {
      if (
        current.hasOverflow === hasOverflow &&
        current.canScrollLeft === canScrollLeft &&
        current.canScrollRight === canScrollRight
      ) {
        return current;
      }
      return { hasOverflow, canScrollLeft, canScrollRight };
    });
  }, []);

  const scrollTabs = useCallback((direction: -1 | 1) => {
    const viewport = tabScrollViewport(tabListRef.current);
    if (!viewport) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    viewport.scrollBy({
      left: direction * Math.max(120, viewport.clientWidth * 0.75),
      behavior: reduceMotion ? "auto" : "smooth",
    });
  }, []);

  const addSurfaceActions = [
    {
      label: "Browser",
      icon: Globe2,
      shortcut: "B",
      available: props.browserAvailable,
      disabledReason: SURFACE_DISABLED_REASONS.browser,
      onClick: props.onAddBrowser,
    },
    {
      label: "Terminal",
      icon: TerminalSquare,
      shortcut: "T",
      available: props.terminalAvailable,
      disabledReason: SURFACE_DISABLED_REASONS.terminal,
      onClick: props.onAddTerminal,
    },
    {
      label: "Files",
      icon: Files,
      shortcut: "F",
      available: props.filesAvailable,
      disabledReason: SURFACE_DISABLED_REASONS.files,
      onClick: props.onAddFiles,
    },
    {
      label: "Diff",
      icon: FileDiff,
      shortcut: "D",
      available: props.diffAvailable,
      disabledReason: SURFACE_DISABLED_REASONS.diff,
      onClick: props.onAddDiff,
    },
    {
      label: "Pull request",
      icon: PullRequestGlyph.pullRequest,
      shortcut: "P",
      available: props.pullRequestAvailable,
      disabledReason: SURFACE_DISABLED_REASONS.pullRequest,
      onClick: props.onAddPullRequest,
    },
    {
      label: "Linked pull requests",
      icon: PullRequestGlyph.link,
      shortcut: "L",
      available: props.pullRequestsAvailable,
      disabledReason: SURFACE_DISABLED_REASONS.pullRequests,
      onClick: props.onAddPullRequests,
    },
    ...(DEVICE_SURFACE_ENABLED
      ? [
          {
            label: "Device",
            icon: Smartphone,
            shortcut: "M",
            available: props.deviceAvailable,
            disabledReason: SURFACE_DISABLED_REASONS.device,
            onClick: props.onAddDevice,
          } as const,
        ]
      : []),
  ] as const;

  const handleAddSurfaceMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const action = surfaceShortcutActionForKey(addSurfaceActions, event.nativeEvent);
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    setAddSurfaceMenuOpen(false);
    action.onClick();
  };

  const handleTabContextMenu = useCallback(
    // `terminalId` is the clicked pane of a split terminal tab; it defaults to the active one.
    async (event: ReactMouseEvent, surface: RightPanelSurface, terminalId?: string) => {
      event.preventDefault();
      event.stopPropagation();

      const api = readLocalApi();
      if (!api) return;

      const surfaceIndex = visibleSurfaces.findIndex((entry) => entry.id === surface.id);
      if (surfaceIndex < 0) return;

      const items: ContextMenuItem<TabContextMenuAction>[] = [];
      if (surface.kind === "device" && props.onRenameDevice)
        items.push({ id: "rename", label: "Rename" });
      if (surface.kind === "file" && surface.attachment === undefined) {
        items.push({ id: "copy-path", label: "Copy path" });
      }
      const threadRef = props.threadRef ?? null;
      const prLink =
        surface.kind === "pull-request" ? threadLinkForPullRequestTab(threadRef, surface) : null;
      const prUrl = surface.kind === "pull-request" ? (prLink?.url ?? surface.url ?? null) : null;
      if (surface.kind === "pull-request") {
        items.push(
          ...pullRequestTabMenuItems({
            url: prUrl,
            link: prLink,
            supportsWatch:
              threadRef !== null &&
              serverConfigs.get(threadRef.environmentId)?.environment.capabilities
                .threadPullRequestWatch === true,
          }),
        );
      }
      const menuPreviewTabId = previewTabIdOf(surface, props.previewSessions);
      // Desktop overlay state only arrives once the preview manager has created
      // the tab. A server session id alone can still be ahead of that, and
      // muting then fails with PreviewTabNotFoundError that nobody surfaces.
      const menuOverlay = menuPreviewTabId
        ? (props.desktopByTabId[menuPreviewTabId] ?? null)
        : null;
      const menuMuted = menuOverlay?.audioMuted ?? false;
      if (surface.kind === "preview") {
        items.push({
          id: "duplicate",
          label: "Duplicate",
          disabled: !props.browserAvailable || !menuPreviewTabId || !props.onDuplicateBrowser,
        });
        // Not gated on audibility: silencing a quiet tab ahead of time is the
        // point, so the item is offered whenever the tab is mutable at all.
        items.push({
          id: "toggle-mute",
          ...tabMuteMenuItem({
            overlay: menuOverlay,
            canResolveRuntimeTabId: props.previewRuntimeTabId !== undefined,
          }),
        });
      }
      const menuTerminalId =
        surface.kind === "terminal" ? (terminalId ?? surface.activeTerminalId) : null;
      const restartOnRestore =
        menuTerminalId === null
          ? undefined
          : props.terminalRestartOnRestoreById?.get(menuTerminalId);
      if (restartOnRestore !== undefined && props.onSetTerminalRestartOnRestore) {
        items.push({
          id: "toggle-restart-on-restore",
          label: "Restart on reopen",
          checked: restartOnRestore,
        });
      }
      if (!tabsFollowThread) {
        items.push(
          { id: "close", label: "Close", separatorBefore: items.length > 0 },
          {
            id: "close-others",
            label: "Close others",
            disabled: visibleSurfaces.length <= 1,
          },
          {
            id: "close-to-right",
            label: "Close to the right",
            disabled: surfaceIndex >= visibleSurfaces.length - 1,
          },
          {
            id: "close-all",
            label: "Close all",
            disabled: visibleSurfaces.length === 0,
          },
        );
      }
      if (items.length === 0) return;

      // The in-app menu rather than the native one, like the chat link menu.
      const action = await showContextMenuFallback(items, { x: event.clientX, y: event.clientY });
      switch (action) {
        case "rename":
          setRenamingDevice(surface.id);
          break;
        case "toggle-restart-on-restore":
          if (menuTerminalId !== null && restartOnRestore !== undefined) {
            props.onSetTerminalRestartOnRestore?.(menuTerminalId, !restartOnRestore);
          }
          break;
        case "copy-path":
          if (surface.kind === "file" && surface.attachment === undefined) {
            props.onCopyFilePath(surface.relativePath);
          }
          break;
        case "duplicate":
          props.onDuplicateBrowser?.(surface);
          break;
        case "toggle-mute": {
          // menuOverlay repeats the disabled gate above: the desktop tab must
          // exist before it can be addressed, however the menu was dismissed.
          const runtimeTabId =
            menuPreviewTabId && menuOverlay
              ? (props.previewRuntimeTabId?.(menuPreviewTabId) ?? null)
              : null;
          if (runtimeTabId) {
            void previewBridge?.setAudioMuted(runtimeTabId, !menuMuted).catch(() => undefined);
          }
          break;
        }
        case "pr-copy-link":
          if (prUrl) void writeTextToClipboard(prUrl, "link");
          break;
        case "pr-open":
          if (prUrl) void api.shell.openExternal(prUrl).catch(() => undefined);
          break;
        case "pr-watch":
        case "pr-unlink":
          if (threadRef && prLink) {
            const reference = {
              threadId: threadRef.threadId,
              host: prLink.host,
              repository: prLink.repository,
              number: prLink.number,
            };
            if (action === "pr-unlink") {
              void unlinkPullRequest({ environmentId: threadRef.environmentId, input: reference });
            } else {
              void watchPullRequest({
                environmentId: threadRef.environmentId,
                input: { ...reference, watching: prLink.watch === undefined },
              });
            }
          }
          break;
        case "close":
          props.onCloseSurface(surface);
          break;
        case "close-others":
          props.onCloseOtherSurfaces(surface);
          break;
        case "close-to-right":
          props.onCloseSurfacesToRight(surface);
          break;
        case "close-all":
          props.onCloseAllSurfaces();
          break;
        case null:
          break;
      }
    },
    [props, serverConfigs, tabsFollowThread, unlinkPullRequest, visibleSurfaces, watchPullRequest],
  );
  const handleTabMouseDown = useCallback((event: ReactMouseEvent) => {
    if (event.button !== 1) return;
    event.preventDefault();
  }, []);
  const handleTabAuxClick = useCallback(
    (event: ReactMouseEvent, surface: RightPanelSurface) => {
      if (event.button !== 1 || tabsFollowThread) return;
      event.preventDefault();
      event.stopPropagation();
      props.onCloseSurface(surface);
    },
    [props, tabsFollowThread],
  );

  useEffect(() => {
    if (!props.activeSurfaceId || !tabScrollState.hasOverflow) return;
    const activeTab = tabListRef.current?.querySelector<HTMLElement>("[data-active-tab='true']");
    activeTab?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [props.activeSurfaceId, tabScrollState.hasOverflow]);

  useEffect(() => {
    const viewport = tabScrollViewport(tabListRef.current);
    if (!viewport) return;

    const content = viewport.firstElementChild;
    const stopObserving = observeResize(
      content ? [viewport, content] : viewport,
      updateTabScrollState,
    );
    viewport.addEventListener("scroll", updateTabScrollState, { passive: true });
    updateTabScrollState();

    return () => {
      stopObserving();
      viewport.removeEventListener("scroll", updateTabScrollState);
    };
  }, [updateTabScrollState]);

  useEffect(() => {
    const viewport = tabScrollViewport(tabListRef.current);
    if (!viewport) return;

    const handleWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      let delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) delta *= 16;
      if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) delta *= viewport.clientWidth;
      if (delta === 0) return;

      const previousScrollLeft = viewport.scrollLeft;
      viewport.scrollLeft += delta;
      if (viewport.scrollLeft === previousScrollLeft) return;
      event.preventDefault();
      updateTabScrollState();
    };

    viewport.addEventListener("wheel", handleWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", handleWheel);
  }, [updateTabScrollState]);

  return (
    <PreviewPanelShell
      mode={props.mode}
      {...(props.maximized !== undefined ? { maximized: props.maximized } : {})}
      {...(props.open !== undefined ? { open: props.open } : {})}
      {...(props.widthStorageKey !== undefined ? { widthStorageKey: props.widthStorageKey } : {})}
      {...(props.defaultWidth !== undefined ? { defaultWidth: props.defaultWidth } : {})}
      {...(props.inlineSize ? { inlineSize: props.inlineSize } : {})}
      {...(props.onActivateType ? { closedWidth: RIGHT_PANEL_TYPE_RAIL_WIDTH } : {})}
      // The world's frame animates its own width around the surfaces when the chat collapses.
      {...(props.floating ? { keepWidthWhenMaximized: true } : {})}
    >
      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div
            className={cn(
              "flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center gap-1 pl-3",
              // The sheet overlays from the viewport top, so its tab bar keeps
              // the titlebar's height: a compact row re-centers the layout
              // controls a few pixels higher and the cluster jumps on open.
              // The window's layout controls span 7rem; the type rail, when shown, covers part
              // of them, and Terminal has no drawer toggle.
              reservesTitleBarControls && !props.layoutControls
                ? props.onActivateType
                  ? activeType === "terminal"
                    ? "pr-12"
                    : "pr-20"
                  : "pr-28"
                : "pr-3",
              "border-border border-b",
              ownsDesktopTitleBar && "drag-region",
              ownsDesktopTitleBar && "wco:pr-(--workspace-native-controls-inset)",
              reservesTitleBarControls && props.maximized && COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
              !showsTabBar && "hidden",
            )}
            data-right-panel-tabbar
          >
            <ScrollArea
              radius="none"
              ref={tabListRef}
              hideScrollbars
              scrollFade
              // Sized to its tabs so the "+" trails them, then shrinks to scroll when they overflow.
              className="w-auto min-w-0 flex-initial"
              data-right-panel-tab-list
            >
              <div className="flex h-full w-max min-w-full items-center gap-1">
                <SortableTabList
                  surfaces={showsTabs ? visibleSurfaces : []}
                  onMove={moveVisibleSurface}
                >
                  {(showsTabs ? visibleSurfaces : []).map((surface) => {
                    const active = surface.id === props.activeSurfaceId;
                    if (
                      surface.kind === "terminal" &&
                      surface.terminalIds.length > 1 &&
                      props.onActivateTerminal &&
                      props.onCloseTerminal
                    ) {
                      const { onActivateTerminal, onCloseTerminal } = props;
                      return (
                        <SortableTab
                          key={surface.id}
                          surfaceId={surface.id}
                          disabled={!moveVisibleSurface}
                          data-active-tab={active}
                          onMouseDown={handleTabMouseDown}
                          onAuxClick={(event) => handleTabAuxClick(event, surface)}
                          onContextMenu={(event) => void handleTabContextMenu(event, surface)}
                          className={cn(
                            "flex h-6 shrink-0 items-center gap-0.5 rounded-md border p-0.5 text-xs",
                            active ? "border-border" : "border-border/60",
                            ownsDesktopTitleBar && "[-webkit-app-region:no-drag]",
                          )}
                        >
                          {surface.terminalIds.map((terminalId) => {
                            const terminalActive =
                              active && terminalId === surface.activeTerminalId;
                            const label =
                              props.terminalLabelsById.get(terminalId) ??
                              getTerminalLabel(terminalId);
                            return (
                              <div
                                key={terminalId}
                                onContextMenu={(event) =>
                                  void handleTabContextMenu(event, surface, terminalId)
                                }
                                className={cn(
                                  "flex h-full min-w-0 max-w-32 items-center gap-1 rounded-[5px] pr-0.5 pl-1",
                                  terminalActive
                                    ? "bg-foreground/10 text-foreground"
                                    : "text-muted-foreground hover:bg-foreground/6 hover:text-foreground",
                                )}
                              >
                                <button
                                  type="button"
                                  className="cursor-pointer flex min-w-0 flex-1 items-center gap-1"
                                  onClick={() => onActivateTerminal(terminalId)}
                                >
                                  <TerminalSquare className="size-3 shrink-0" />
                                  <span className="truncate">{label}</span>
                                </button>
                                <button
                                  type="button"
                                  className="cursor-pointer flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
                                  aria-label={`Close ${label}`}
                                  onClick={(event) =>
                                    onCloseTerminal(terminalId, event.currentTarget)
                                  }
                                >
                                  <X className="size-3" />
                                </button>
                              </div>
                            );
                          })}
                        </SortableTab>
                      );
                    }
                    const pending = props.pendingSurfaceIds.has(surface.id);
                    const title = surfaceTitle(
                      surface,
                      props.previewSessions,
                      props.terminalLabelsById,
                    );
                    const previewTabId = previewTabIdOf(surface, props.previewSessions);
                    // Desktop state is keyed by the session id, but desktop actions
                    // must be addressed with the runtime id.
                    const audio = tabAudioState(
                      previewTabId ? (props.desktopByTabId[previewTabId] ?? null) : null,
                    );
                    const audioRuntimeTabId = previewTabId
                      ? (props.previewRuntimeTabId?.(previewTabId) ?? null)
                      : null;
                    return (
                      <SortableTab
                        key={surface.id}
                        surfaceId={surface.id}
                        disabled={
                          !moveVisibleSurface ||
                          renamingDevice === surface.id ||
                          // Pinned first.
                          surface.kind === "pull-requests"
                        }
                        data-active-tab={active}
                        onMouseDown={handleTabMouseDown}
                        // The whole tab activates, not just its title: a pull request's
                        // `#123` title leaves most of the tab outside the title button.
                        onClick={() => props.onActivate(surface)}
                        onAuxClick={(event) => handleTabAuxClick(event, surface)}
                        onContextMenu={(event) => void handleTabContextMenu(event, surface)}
                        className={cn(
                          "cursor-pointer flex h-6 max-w-40 shrink-0 items-center gap-1 rounded-md pl-1.5 text-xs",
                          tabsFollowThread ? "pr-2" : "pr-1",
                          ownsDesktopTitleBar && "[-webkit-app-region:no-drag]",
                          active
                            ? "bg-foreground/10 text-foreground"
                            : "text-muted-foreground hover:bg-foreground/6 hover:text-foreground",
                        )}
                      >
                        <span className="relative flex size-4 shrink-0 items-center justify-center">
                          <SurfaceIcon
                            surface={surface}
                            sessions={props.previewSessions}
                            desktopByTabId={props.desktopByTabId}
                            theme={resolvedTheme}
                            environmentId={props.environmentId}
                            pullRequestStatusSeeds={props.pullRequestStatusSeeds}
                          />
                          {pending && !tabsFollowThread ? (
                            <span
                              className="absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full bg-current"
                              aria-hidden
                            />
                          ) : null}
                        </span>
                        {audio === "none" || !audioRuntimeTabId ? null : (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <button
                                  type="button"
                                  className="cursor-pointer flex size-4 shrink-0 items-center justify-center rounded-sm hover:bg-muted"
                                  aria-label={
                                    audio === "muted" ? `Unmute ${title}` : `Mute ${title}`
                                  }
                                  onClick={(event) => {
                                    // Sibling of the close button, inside a tab that
                                    // activates on click: keep this to the toggle.
                                    event.stopPropagation();
                                    void previewBridge
                                      ?.setAudioMuted(audioRuntimeTabId, audio !== "muted")
                                      .catch(() => undefined);
                                  }}
                                >
                                  <MorphIcon
                                    className="size-3"
                                    icon={audio === "muted" ? VolumeOff : Volume2}
                                  />
                                </button>
                              }
                            />
                            <TooltipPopup>
                              {audio === "muted" ? "Unmute tab" : "Mute tab"}
                            </TooltipPopup>
                          </Tooltip>
                        )}
                        {renamingDevice === surface.id ? (
                          <input
                            aria-label="Device tab name"
                            className="w-24 min-w-0 rounded-sm bg-background px-1 outline-none ring-1 ring-inset ring-ring"
                            defaultValue={title}
                            ref={(element) => {
                              element?.focus();
                              element?.select();
                            }}
                            onBlur={(event) => {
                              props.onRenameDevice?.(surface.id, event.currentTarget.value);
                              setRenamingDevice(null);
                            }}
                            onKeyDown={(event) => {
                              event.stopPropagation();
                              if (event.key === "Enter") event.currentTarget.blur();
                              if (event.key === "Escape") {
                                event.preventDefault();
                                event.currentTarget.value = title;
                                event.currentTarget.blur();
                              }
                            }}
                          />
                        ) : (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <button
                                  type="button"
                                  onDoubleClick={() => {
                                    if (surface.kind === "device" && props.onRenameDevice)
                                      setRenamingDevice(surface.id);
                                  }}
                                  className="cursor-pointer flex min-w-0 flex-1 items-center"
                                >
                                  <span className="truncate">{title}</span>
                                </button>
                              }
                            />
                            <TooltipPopup>
                              {surface.kind === "device" ? (
                                <DeviceTabTooltip
                                  surface={surface}
                                  environmentId={props.environmentId}
                                  title={title}
                                />
                              ) : (
                                title
                              )}
                            </TooltipPopup>
                          </Tooltip>
                        )}
                        {tabsFollowThread ? null : (
                          <button
                            type="button"
                            className="cursor-pointer flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
                            aria-label={`Close ${title}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              props.onCloseSurface(surface, event.currentTarget);
                            }}
                          >
                            <X className="size-3" />
                          </button>
                        )}
                      </SortableTab>
                    );
                  })}
                </SortableTabList>
              </div>
            </ScrollArea>
            <div className="mr-auto flex shrink-0 items-center">
              {props.open !== false && activeType !== null ? (
                <div className="flex shrink-0 items-center gap-0.5">
                  {canAddToActiveType ? (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            aria-label={`New ${rightPanelSurfaceTypeLabel(activeType).toLowerCase()} tab`}
                            className="shrink-0"
                            size="icon-xs"
                            variant="ghost-muted"
                            onClick={addToActiveType}
                          />
                        }
                      >
                        <Plus className="size-3.5" />
                      </TooltipTrigger>
                      <TooltipPopup>
                        New {rightPanelSurfaceTypeLabel(activeType).toLowerCase()} tab
                      </TooltipPopup>
                    </Tooltip>
                  ) : null}
                </div>
              ) : props.open !== false ? (
                <Menu open={addSurfaceMenuOpen} onOpenChange={setAddSurfaceMenuOpen}>
                  <MenuTrigger
                    ref={addSurfaceTriggerRef}
                    render={
                      <Button
                        aria-label="Add panel surface"
                        className="shrink-0"
                        size="icon-xs"
                        variant="ghost-muted"
                      />
                    }
                  >
                    <Plus className="size-3.5" />
                  </MenuTrigger>
                  <MenuPopup
                    align="start"
                    side="bottom"
                    sideOffset={6}
                    onKeyDownCapture={handleAddSurfaceMenuKeyDown}
                  >
                    {addSurfaceActions.map((action) => {
                      const Icon = action.icon;
                      // Browser collapses into one row: clicking the trigger opens
                      // the default profile (the common case stays one click),
                      // while hover or arrow reveals the profiles. The choice
                      // lives at open time because a tab's profile is fixed then —
                      // Electron only honours a partition before attach.
                      if (action.label === "Browser" && action.available) {
                        return (
                          <MenuSub key={action.label}>
                            <MenuSubTrigger
                              className="[&>svg:last-child]:ms-0"
                              aria-keyshortcuts={action.shortcut}
                              onClick={(event) => {
                                const pointerType =
                                  "pointerType" in event.nativeEvent &&
                                  typeof event.nativeEvent.pointerType === "string"
                                    ? event.nativeEvent.pointerType
                                    : undefined;
                                // Touch has no hover path to the profile choices:
                                // its first tap opens the submenu, then a profile
                                // is selected there. Mouse click keeps the common
                                // default-profile action at one click.
                                if (!shouldOpenDefaultBrowserProfileFromMenuClick(pointerType))
                                  return;
                                setAddSurfaceMenuOpen(false);
                                action.onClick();
                              }}
                            >
                              <Icon />
                              {action.label}
                              <MenuShortcut>{action.shortcut}</MenuShortcut>
                            </MenuSubTrigger>
                            {/*
                          Capped and truncated: profile names are user-supplied
                          and run to 48 characters, which would otherwise widen
                          the popup to fit-content and wrap.
                        */}
                            <MenuSubPopup className="max-w-56">
                              {browserProfiles.map((profile) => (
                                <MenuItem
                                  key={profile.id}
                                  onClick={() => props.onAddBrowserInProfile(profile.id)}
                                >
                                  <span className="min-w-0 truncate">{profile.name}</span>
                                </MenuItem>
                              ))}
                            </MenuSubPopup>
                          </MenuSub>
                        );
                      }
                      return (
                        <SurfaceMenuItem
                          key={action.label}
                          available={action.available}
                          disabledReason={action.disabledReason}
                          shortcut={action.shortcut}
                          onClick={action.onClick}
                        >
                          <Icon />
                          {action.label}
                        </SurfaceMenuItem>
                      );
                    })}
                  </MenuPopup>
                </Menu>
              ) : null}
            </div>
            {tabScrollState.hasOverflow ? (
              <div
                className="flex shrink-0 items-center gap-0.5 [-webkit-app-region:no-drag]"
                role="group"
                aria-label="Scroll panel tabs"
              >
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span className="inline-flex">
                        <Button
                          aria-label="Scroll tabs left"
                          disabled={!tabScrollState.canScrollLeft}
                          onClick={() => scrollTabs(-1)}
                          size="icon-xs"
                          variant="ghost"
                        >
                          <ChevronLeft />
                        </Button>
                      </span>
                    }
                  />
                  <TooltipPopup>Scroll tabs left</TooltipPopup>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span className="inline-flex">
                        <Button
                          aria-label="Scroll tabs right"
                          disabled={!tabScrollState.canScrollRight}
                          onClick={() => scrollTabs(1)}
                          size="icon-xs"
                          variant="ghost"
                        >
                          <ChevronRight />
                        </Button>
                      </span>
                    }
                  />
                  <TooltipPopup>Scroll tabs right</TooltipPopup>
                </Tooltip>
              </div>
            ) : null}
            {activeDeviceSurface && props.environmentId ? (
              <DeviceRepairInputButton
                environmentId={props.environmentId}
                surface={activeDeviceSurface}
              />
            ) : null}
            {props.layoutControls}
            {ownsDesktopTitleBar && !props.layoutControls ? (
              // Keeps the tabs clear of the window controls when the layout toggles live elsewhere.
              <span aria-hidden className="hidden w-24 shrink-0 wco:block" />
            ) : null}
            {ownsDesktopTitleBar ? (
              <span
                aria-hidden
                className="pointer-events-none fixed top-[var(--workspace-controls-top)] right-[var(--workspace-controls-right)] h-[var(--workspace-topbar-height)] w-28 [-webkit-app-region:no-drag]"
              />
            ) : null}
          </div>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-right-panel-surface-content>
            {props.activeSurfaceId === null && showsBrowserLauncher && props.threadRef ? (
              <BrowserLauncher
                threadRef={props.threadRef}
                configuredUrls={props.configuredPreviewUrls}
              />
            ) : props.activeSurfaceId === null && activeType !== null ? (
              <RightPanelTypeEmptyState
                type={activeType}
                available={activeTypeAvailable}
                onAdd={addToActiveType}
              />
            ) : props.activeSurfaceId === null ? (
              <RightPanelEmptyState
                onAddBrowser={props.onAddBrowser}
                onAddBrowserInProfile={props.onAddBrowserInProfile}
                browserProfiles={browserProfiles}
                onAddTerminal={props.onAddTerminal}
                onAddDiff={props.onAddDiff}
                onAddFiles={props.onAddFiles}
                onAddPullRequest={props.onAddPullRequest}
                onAddPullRequests={props.onAddPullRequests}
                onAddDevice={props.onAddDevice}
                browserAvailable={props.browserAvailable}
                terminalAvailable={props.terminalAvailable}
                diffAvailable={props.diffAvailable}
                filesAvailable={props.filesAvailable}
                pullRequestAvailable={props.pullRequestAvailable}
                pullRequestsAvailable={props.pullRequestsAvailable}
                deviceAvailable={props.deviceAvailable}
              />
            ) : (
              props.children
            )}
          </div>
          {props.terminalDrawer}
        </div>
        {props.onActivateType ? (
          <RightPanelTypeRail
            surfaces={props.surfaces}
            browserAvailable={props.browserAvailable}
            terminalAvailable={props.terminalAvailable}
            diffAvailable={props.diffAvailable}
            filesAvailable={props.filesAvailable}
            pullRequestAvailable={props.pullRequestAvailable}
            pullRequestsAvailable={props.pullRequestsAvailable}
            deviceAvailable={props.deviceAvailable}
            {...(props.neverAvailable === undefined
              ? {}
              : { neverAvailable: props.neverAvailable })}
            {...(props.diffHasChanges === undefined
              ? {}
              : { diffHasChanges: props.diffHasChanges })}
            className="border-border border-l"
            activeType={activeType}
            onActivateType={props.onActivateType}
          />
        ) : null}
      </div>
    </PreviewPanelShell>
  );
}

function DeviceTabTooltip(props: {
  surface: Extract<RightPanelSurface, { kind: "device" }>;
  environmentId: EnvironmentId | null;
  title: string;
}) {
  const target = props.surface.target;
  const { state } = useDeviceState(target ? props.environmentId : null);
  const device = target
    ? state.devices.find((entry) => entry.hostId === target.hostId && entry.id === target.deviceId)
    : undefined;
  const host = target ? state.hosts.find((entry) => entry.id === target.hostId) : undefined;
  return (
    <div className="flex flex-col gap-0.5">
      <span>{props.title}</span>
      {target ? (
        <span className="text-muted-foreground">
          {host?.label ?? "Device host"} ·{" "}
          {device?.version ?? (target.platform === "ios" ? "iOS" : "Android")}
        </span>
      ) : null}
    </div>
  );
}
