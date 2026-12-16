import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { resolveProviderSkillsForCwd } from "@t3tools/client-runtime/providerSkills";
import { presentPendingBackgroundWork } from "@t3tools/client-runtime/state/thread-execution";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import {
  type AssistantCitation,
  isProviderNativeSubagentThread,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  type ScopedThreadRef,
  type ServerProvider,
  type TimestampFormat,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import {
  ArchiveIcon,
  ArrowUpLeftIcon,
  ChevronDownIcon,
  Maximize2Icon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

import { isStandaloneArchiveAgentPrompt } from "../../composer-logic";
import type { AssistantCitationSourceAnchor } from "../../lib/assistantTextSelection";
import { standaloneModelContext } from "../../lib/modelContext";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useThreadActions } from "../../hooks/useThreadActions";
import { formatShortcutLabel } from "../../keybindings";
import { observeResize } from "../../lib/observeResize";
import { cn, newMessageId } from "../../lib/utils";
import {
  readEnvironmentSupportsTitleRegeneration,
  useProject,
  useServerConfigs,
  useThreadProjection,
  useThreadShell,
} from "../../state/entities";
import { derivePendingApprovals, derivePendingUserInputs } from "../../session-logic";
import { isImageAttachment, type ChatMessage } from "../../types";
import { threadEnvironment } from "../../state/threads";
import { useTheme } from "../../hooks/useTheme";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Button, InlineButton } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ProjectFavicon } from "../ProjectFavicon";
import {
  PrStatusTooltipContent,
  prStatusIndicator,
  useLinkedThreadPullRequest,
} from "../ThreadStatusIndicators";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "../chat/composerPromptHistory";
import { assistantCitationSourceProps } from "../chat/AssistantCitationSource";
import { AssistantSelectionToolbar } from "../chat/AssistantSelectionToolbar";
import { BackgroundWorkCard } from "../chat/BackgroundWorkCard";
import { ComposerBanner } from "../chat/ComposerBanner";
import { ComposerEffortColumn, describeComposerEffort } from "../chat/ComposerModelEffort";
import { ExpandedImageDialog } from "../chat/ExpandedImageDialog";
import {
  MESSAGE_IMAGE_GRID_MAX,
  MessageImageStack,
  UserImageThumbnail,
} from "../chat/MessageImages";
import { expandedImageKey, type ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import {
  ClampedUserMessage,
  type UserMessageChipState,
  UserMessageActions,
  useMessageWithImagePreviews,
} from "../chat/MessagesTimeline";
import { ComposerPendingUserInputPanel } from "../chat/ComposerPendingUserInputPanel";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import {
  type EditQueuedRunRequest,
  QueuedRunsControl,
  type QueuedRunsControlHandle,
  useQueuedSteerShortcutLabel,
} from "../chat/QueuedRunsControl";
import { type QueuedRunEdit, queuedRunEditCommandInput } from "../chat/queuedMessageEdit";
import { useQueuedRunEdit } from "../chat/useQueuedRunEdit";
import { BubbleApproval } from "./BubbleApproval";
import { BubbleComposer, type BubbleComposerHandle } from "./BubbleComposer";
import type { BubbleSlashCommand } from "./useBubbleSuggestions";
import type { CharacterFacts } from "./engine/facts";
import { AppIcon } from "./AppIcon";
import { CharacterHueButton } from "./CharacterHueButton";
import { useBubbleAttachments } from "./useBubbleAttachments";
import { useBubbleModel } from "./useBubbleModel";
import { useBubbleQuestion } from "./useBubbleQuestion";
import { ARCHIVE_SHORTCUT, confirmArchive, useArchiveShortcut } from "./useArchiveShortcut";
import { LatestTurn } from "./LatestTurn";
import { RollingSwap } from "./RollingSwap";
import { useLastExchange } from "./useLastExchange";
import { useWorldLookStore } from "./worldLookStore";
import { worktreeLabel } from "./worktreeLabel";

const ARCHIVE_AGENT_COMMANDS: ReadonlyArray<BubbleSlashCommand> = [
  { command: "archive-agent", description: "Archive this agent and its thread" },
];

/**
 * Whether the character's thread has a run to stop: working, waiting on you,
 * or still running something in the background. Subagents stop with their parent.
 */
export function isStoppable(facts: CharacterFacts): boolean {
  if (facts.kid) return false;
  // A settled turn can still own a background command (a dev server, a watch loop).
  if (facts.backgroundTask) return true;
  if (facts.status === "waiting") return facts.hasWorkingKids;
  return ["working", "approval", "input"].includes(facts.status);
}

const EMPTY_SKILLS: UserMessageChipState["skills"] = [];
const EMPTY_PROVIDERS: ReadonlyArray<ServerProvider> = [];
const NOOP = () => {};

const NO_MODIFIERS = {
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  modKey: false,
};
// Handled by the composer's Enter key.
const EXPAND_SHORTCUT = formatShortcutLabel({ ...NO_MODIFIERS, key: "enter", modKey: true });
// How long after your input a scroll still counts as yours.
const SCROLLED_BY_YOU_MS = 300;

/**
 * A quick reply box beside a character: send a message without leaving the
 * world, or expand into the full chat with whatever was typed so far.
 * The text box, files, voice and send live in BubbleComposer, shared by both bubbles.
 */
export function WorldBubble(props: {
  readonly facts: CharacterFacts;
  readonly onClose: () => void;
  readonly onExpand: () => void;
  /** The thread was archived; the world plays the character's exit. */
  readonly onArchived: () => void;
  /** Start listening at once and send what was said: a voice command. */
  readonly listen?: boolean;
  /** The family colour the character wears now. */
  readonly hue: number;
  /** Repaint the character's family: it and its subagents (or its parent and siblings). */
  readonly onHueChange: (hue: number) => void;
  /** The agent lives on the mainland, in a folder of its own rather than a worktree. */
  readonly onMainland?: boolean;
  /** Opens the parent's bubble; only a subagent whose parent is in the world has one. */
  readonly onOpenParent?: (() => void) | undefined;
}) {
  const { facts, onClose, onExpand, onArchived, listen = false, hue, onHueChange } = props;
  const { archiveThread } = useThreadActions();
  const thread = useThreadShell(facts.ref);
  const readOnly = thread !== null && isProviderNativeSubagentThread(thread.source);
  const project = useProject(
    thread === null ? null : { environmentId: thread.environmentId, projectId: thread.projectId },
  );
  // Suggestions come from where the thread works and the provider it talks to.
  const providers = useServerConfigs().get(facts.ref.environmentId)?.providers;
  const provider =
    providers?.find((candidate) => candidate.instanceId === thread?.modelSelection.instanceId) ??
    null;
  const { sent: lastSent } = useLastExchange(facts.ref);
  const timestampFormat = useEnvironmentSettings(
    facts.ref.environmentId,
    (settings) => settings.timestampFormat,
  );
  const lastSentForPin = useMemo(
    () =>
      lastSent === null ? null : { ...lastSent, createdAt: DateTime.formatIso(lastSent.createdAt) },
    [lastSent],
  );
  // The exchange opens scrolled to its end, where the latest words are, and follows the agent's
  // work as it grows unless you scrolled up to read.
  const exchange = useRef<HTMLDivElement>(null);
  // Held as state too: the Cite toolbar listens on it once it is mounted.
  const [exchangeElement, setExchangeElement] = useState<HTMLDivElement | null>(null);
  const attachExchange = useCallback((element: HTMLDivElement | null) => {
    exchange.current = element;
    setExchangeElement(element);
  }, []);
  const exchangeContent = useRef<HTMLDivElement>(null);
  const exchangeFooter = useRef<HTMLDivElement>(null);
  const followingEnd = useRef(true);
  // When you last wheeled, touched, clicked or keyed in the exchange: a scroll right after is yours.
  const scrolledByYouAt = useRef(Number.NEGATIVE_INFINITY);
  const markScrolledByYou = () => {
    scrolledByYouAt.current = performance.now();
  };
  // Scrolled up away from the latest words: offers a way back down.
  const [awayFromEnd, setAwayFromEnd] = useState(false);
  const { resolvedTheme } = useTheme();
  // Both messages render as the chat does, chips and skills included.
  const cwd = thread?.worktreePath ?? project?.workspaceRoot ?? null;
  const skills = useMemo(
    () => (provider === null ? EMPTY_SKILLS : resolveProviderSkillsForCwd(provider, cwd)),
    [provider, cwd],
  );
  const chips = useMemo<UserMessageChipState>(
    () => ({
      threadRef: facts.ref,
      markdownCwd: cwd ?? undefined,
      resolvedTheme,
      workspaceRoot: project?.workspaceRoot,
      skills,
      activeThreadEnvironmentId: facts.ref.environmentId,
      // The sent message's chips are labels only.
      openPullRequest: NOOP,
      onImageExpand: NOOP,
    }),
    [facts.ref, cwd, resolvedTheme, project?.workspaceRoot, skills],
  );
  useLayoutEffect(() => {
    const element = exchange.current;
    const content = exchangeContent.current;
    const footer = exchangeFooter.current;
    if (element === null || content === null || footer === null) return;
    const toEnd = () => {
      if (followingEnd.current) element.scrollTop = element.scrollHeight;
    };
    toEnd();
    // The footer grows when a run banner appears; following the end keeps it off the last lines.
    return observeResize([content, footer], toEnd);
  }, []);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const interruptTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const updateMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const editQueuedRun = useOrchestrationCommand(threadEnvironment.editQueuedRun, {
    reportFailure: false,
  });
  // Work that outlives the turn (dev servers, watch loops, subagents), as the chat shows it once
  // the turn settles.
  const backgroundWork = useMemo(
    () =>
      facts.status === "working" || thread === null
        ? null
        : presentPendingBackgroundWork(thread.pendingBackgroundTasks),
    [facts.status, thread],
  );
  const regeneratingTitle = thread?.titleRegeneration != null;
  const worktree = thread === null || props.onMainland ? null : worktreeLabel(thread);
  // The character's hat, so its portrait matches the one on the map.
  const hat = useWorldLookStore((state) => state.looks.get(facts.key)?.hat ?? null);
  // The thread's pull request, resolved as the sidebar does.
  const pullRequest = useLinkedThreadPullRequest(
    facts.ref.environmentId,
    thread?.linkedPullRequest,
    thread !== null,
    thread?.pullRequests,
    thread?.branchPullRequest,
  );
  const pr = pullRequest?.pr ?? null;
  const prStatus = prStatusIndicator(pr, pullRequest?.sourceControlProvider);
  // The thread's composer draft, shared with the chat panel: what you type in either shows in both.
  const threadDraftTarget = useMemo(
    () => scopeThreadRef(facts.ref.environmentId, facts.ref.threadId),
    [facts.ref.environmentId, facts.ref.threadId],
  );
  const projection = useThreadProjection(facts.ref)?.projection ?? null;
  // Editing a queued message, as in the chat (and shared with it): the text box holds the
  // message, and sending saves it in place.
  const queuedRunEdit = useQueuedRunEdit({
    environmentId: facts.ref.environmentId,
    threadRef: facts.ref,
    baseDraftTarget: threadDraftTarget,
    projection,
  });
  const editing = queuedRunEdit.editing;
  const draftTarget = queuedRunEdit.draftTarget;
  const composer = useRef<BubbleComposerHandle>(null);
  const queuedRuns = useRef<QueuedRunsControlHandle>(null);
  const steerShortcutLabel = useQueuedSteerShortcutLabel(projection);
  const text = useComposerDraftStore((store) => store.getComposerDraft(draftTarget)?.prompt ?? "");
  const setText = (next: string) => useComposerDraftStore.getState().setPrompt(draftTarget, next);
  const attachments = useBubbleAttachments(facts.ref.environmentId, draftTarget);
  // The thread's model and effort, shared with the full chat's picker.
  const model = useBubbleModel({
    threadRef: threadDraftTarget,
    thread,
    projection,
    project,
    prompt: text,
    onPromptChange: setText,
    onBlocked: (message) => setState({ phase: "error", message }),
  });
  const [state, setState] = useState<
    | { readonly phase: "idle" | "sending" | "stopping" | "archiving" }
    | { readonly phase: "error"; message: string }
  >({ phase: "idle" });

  // Errors from the composer (files, voice) share the status line with the bubble's own.
  const showError = (message: string | null) =>
    setState((current) =>
      message !== null
        ? { phase: "error", message }
        : current.phase === "error"
          ? { phase: "idle" }
          : current,
    );

  // What the agent waits on you for, oldest first. An approval comes before a question, as in
  // the chat.
  const pending = useMemo(() => {
    if (projection === null) return null;
    const requests = derivePendingThreadRequests(projection);
    return {
      approvals: derivePendingApprovals(requests.approvals),
      question: derivePendingUserInputs(requests.userInputs)[0] ?? null,
    };
  }, [projection]);
  const approval = pending?.approvals[0] ?? null;
  // The agent's open question takes the text box: what you send answers it. One that can no
  // longer be answered stays on show, and the box sends messages again.
  const question = useBubbleQuestion(
    facts.ref,
    approval === null ? (pending?.question ?? null) : null,
    showError,
  );
  // An edit in progress keeps the text box for the queued message.
  const asking = editing === null && question.request !== null && question.answerable;

  // Text selected in the exchange is quoted in the text box, as in the chat.
  const cite = (citation: AssistantCitation, sourceAnchor: AssistantCitationSourceAnchor) => {
    if (asking) {
      showError("Answer the question before citing.");
      return false;
    }
    if (composer.current?.cite(citation, sourceAnchor) === true) return true;
    showError("The text box is busy. Try citing again in a moment.");
    return false;
  };

  const saveEdit = async (said: string, edit: QueuedRunEdit) => {
    if (state.phase === "sending" || attachments.preparing) return;
    const message = said.trim();
    const staged = attachments.attachments.length;
    if (message === "" && edit.existingAttachments.length === 0 && staged === 0) return;
    if (edit.existingAttachments.length + staged > PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
      setState({
        phase: "error",
        message: `A message can have at most ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} attachments.`,
      });
      return;
    }
    setState({ phase: "sending" });
    let outgoing;
    try {
      outgoing = await attachments.prepareForSend(message);
    } catch (error) {
      setState({
        phase: "error",
        message: error instanceof Error ? error.message : "Could not attach the files.",
      });
      return;
    }
    const result = await editQueuedRun({
      environmentId: facts.ref.environmentId,
      input: queuedRunEditCommandInput({
        editing: edit,
        text: outgoing.text,
        attachments: [...edit.existingAttachments, ...outgoing.attachments],
        newContext: outgoing.context,
      }),
    });
    if (result._tag === "Failure") {
      setState({ phase: "error", message: "Could not save the edited queued message." });
      return;
    }
    attachments.sent();
    queuedRunEdit.end();
    setState({ phase: "idle" });
    composer.current?.focusAtEnd();
  };

  const beginEdit = (request: EditQueuedRunRequest) => {
    queuedRunEdit.begin(request);
    composer.current?.focusAtEnd();
  };

  const cancelEdit = () => {
    queuedRunEdit.end();
    composer.current?.focusAtEnd();
  };

  const send = async (said: string) => {
    if (editing !== null) return saveEdit(said, editing);
    if (asking) {
      if (question.answer(said)) setText("");
      return;
    }
    const message = said.trim();
    const hasAttachments = attachments.attachments.length > 0;
    if (message === "" && !hasAttachments) return;
    if (!hasAttachments && isStandaloneArchiveAgentPrompt(message)) {
      setText("");
      return archive(null, false);
    }
    // A lone model chip switches this thread's model, as the chat does.
    const standaloneModel = hasAttachments ? null : standaloneModelContext(message);
    if (standaloneModel !== null) {
      if (model === null) {
        setState({ phase: "error", message: "The model list is still loading." });
      } else if (
        model.picker.onInstanceModelChange(standaloneModel.instanceId, standaloneModel.model)
      ) {
        setText("");
      }
      return;
    }
    if (thread === null || state.phase === "sending" || attachments.preparing) return;
    setState({ phase: "sending" });
    // What you send is the newest words: the exchange follows it down, even from up the scroll.
    followingEnd.current = true;
    setAwayFromEnd(false);
    let outgoing;
    try {
      outgoing = await attachments.prepareForSend(message);
    } catch (error) {
      setState({
        phase: "error",
        message: error instanceof Error ? error.message : "Could not attach the files.",
      });
      return;
    }
    const result = await startTurn({
      environmentId: facts.ref.environmentId,
      input: {
        threadId: facts.ref.threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: outgoing.text || ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
          attachments: [...outgoing.attachments],
          ...(outgoing.context !== undefined ? { context: outgoing.context } : {}),
        },
        // As the chat sends it: the model and effort picked for this thread.
        ...(model !== null ? { modelSelection: model.modelSelection } : {}),
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        // Never interrupts a running turn: the message waits for it to end.
        dispatchMode: "queue",
      },
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      setState({
        phase: "error",
        message: error instanceof Error ? error.message : "Could not send the message.",
      });
      return;
    }
    // Sent: the bubble stays for the next message, and the shared draft is empty again.
    attachments.sent();
    setState({ phase: "idle" });
  };

  const stop = async () => {
    if (state.phase === "stopping") return;
    setState({ phase: "stopping" });
    const result = await interruptTurn({
      environmentId: facts.ref.environmentId,
      input: { threadId: facts.ref.threadId },
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      setState({
        phase: "error",
        message: error instanceof Error ? error.message : "Could not stop the run.",
      });
      return;
    }
    setState({ phase: "idle" });
  };

  // The new title arrives on the thread shell; until then the button spins.
  const regenerateTitle = async () => {
    if (regeneratingTitle) return;
    const result = await updateMetadata({
      environmentId: facts.ref.environmentId,
      input: { threadId: facts.ref.threadId, regenerateTitle: true },
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      setState({
        phase: "error",
        message: error instanceof Error ? error.message : "Could not regenerate the title.",
      });
    }
  };

  // Archive, not delete: it can be undone from the toast or Settings → Archived.
  // Sending `$archive-agent` alone is already deliberate, so it skips the confirmation.
  const archive = async (anchor: Element | null, confirm = true) => {
    if (state.phase === "archiving") return;
    if (confirm && !(await confirmArchive(anchor))) return;
    setState({ phase: "archiving" });
    const result = await archiveThread(facts.ref);
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      setState({
        phase: "error",
        message:
          error instanceof Error && error.message !== "" ? error.message : "Could not archive.",
      });
      return;
    }
    onArchived();
  };

  useArchiveShortcut(() => archive(null));

  // The draft is the chat's own, so the full chat opens with it as it stands.
  const expand = onExpand;

  const header = (
    <>
      {/* Drags the bubble (BubbleResizeFrame); its buttons and link still click. */}
      <div
        data-bubble-drag-handle=""
        className="-mx-2.5 flex cursor-grab touch-none items-center gap-2 border-b border-border px-2.5 pb-2 active:cursor-grabbing"
      >
        {/* The project's icon and the character, as the world chat's header shows them. */}
        {props.onMainland || project !== null ? (
          // A white tile keeps any icon legible on any background.
          <span className="flex shrink-0 rounded-md bg-white">
            {props.onMainland || project === null ? (
              <AppIcon className="size-9 rounded-md" />
            ) : (
              <ProjectFavicon project={project} className="size-9" />
            )}
          </span>
        ) : null}
        <CharacterHueButton
          hue={hue}
          hat={hat}
          kid={facts.kid}
          onHueChange={onHueChange}
          side="bottom"
          className="w-7 self-stretch"
        />
        <div className="min-w-0 flex-1">
          <p className={cn("truncate text-sm font-medium", regeneratingTitle && "opacity-55")}>
            {facts.title || "Untitled thread"}
          </p>
          {worktree !== null ? (
            <p className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
              <span className="truncate">{worktree}</span>
              {pr !== null && prStatus !== null ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <a
                        href={pr.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={cn(
                          "flex shrink-0 items-center gap-1 tabular-nums hover:underline",
                          prStatus.colorClass,
                        )}
                      >
                        <prStatus.Icon className="size-3.5" />#{pr.number}
                      </a>
                    }
                  />
                  <TooltipPopup>
                    <PrStatusTooltipContent status={prStatus} />
                  </TooltipPopup>
                </Tooltip>
              ) : null}
            </p>
          ) : null}
        </div>
        {readEnvironmentSupportsTitleRegeneration(facts.ref.environmentId) ? (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={regeneratingTitle ? "Regenerating title" : "Regenerate title"}
            title={regeneratingTitle ? "Regenerating title…" : "Regenerate title"}
            disabled={regeneratingTitle}
            onClick={() => void regenerateTitle()}
          >
            <RefreshCwIcon className={cn(regeneratingTitle && "animate-spin")} />
          </Button>
        ) : null}
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="Archive this thread"
                aria-keyshortcuts="Alt+A"
                disabled={state.phase === "archiving"}
                onClick={(event) => void archive(event.currentTarget)}
              />
            }
          >
            <ArchiveIcon className="text-warning" />
          </TooltipTrigger>
          <TooltipPopup side="top">
            <span className="flex items-center gap-2">
              Archive this thread <Kbd>{ARCHIVE_SHORTCUT}</Kbd>
            </span>
          </TooltipPopup>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="Open full chat"
                aria-keyshortcuts="Control+Enter Meta+Enter"
                onClick={expand}
              />
            }
          >
            <Maximize2Icon />
          </TooltipTrigger>
          <TooltipPopup side="top">
            <span className="flex items-center gap-2">
              Open full chat <Kbd>{EXPAND_SHORTCUT}</Kbd>
            </span>
          </TooltipPopup>
        </Tooltip>
        <Button variant="ghost" size="icon-xs" aria-label="Close" onClick={onClose}>
          <XIcon />
        </Button>
      </div>
      {/* The last exchange as the chat shows it: yours in a bubble on the right, then everything
          the agent did after it, with a few earlier exchanges above that load further as you
          scroll up. As tall as the bubble is resized to: the turn scrolls under your message,
          which stays pinned on top. Ruled off below, edge to edge, like the header; gone while
          empty. */}
      <div
        ref={attachExchange}
        data-assistant-citation-viewport="true"
        onScroll={(event) => {
          const element = event.currentTarget;
          // A pin heads its exchange's box: it sticks once that box starts above the top,
          // and what scrolls under it fades. All reads before any writes, for one layout.
          const top = element.getBoundingClientRect().top;
          const pins = [...element.querySelectorAll<HTMLElement>("[data-exchange-pin]")];
          const stuck = pins.map(
            (pin) => (pin.parentElement?.getBoundingClientRect().top ?? top) < top,
          );
          pins.forEach((pin, index) => pin.toggleAttribute("data-stuck", stuck[index]));
          // Only you scrolling away stops the follow. Layout moving the box, as when an earlier
          // exchange drops off the top on send, leaves it be, and the next resize rejoins the end.
          if (element.scrollHeight - element.scrollTop - element.clientHeight < 4) {
            followingEnd.current = true;
          } else if (performance.now() - scrolledByYouAt.current < SCROLLED_BY_YOU_MS) {
            followingEnd.current = false;
          }
          setAwayFromEnd(!followingEnd.current);
        }}
        onWheel={markScrolledByYou}
        onTouchMove={markScrolledByYou}
        onPointerDown={markScrolledByYou}
        onKeyDown={markScrolledByYou}
        // No scroll anchoring: it pins whatever row is in view as the oldest exchange drops off
        // the top on send, which reads as scrolling up and stops following the end.
        className="-mx-2.5 mt-1 flex h-(--bubble-body-height) flex-col overflow-y-auto [overflow-anchor:none] border-b border-border px-2.5 text-bubble has-[>[data-exchange]:empty]:hidden"
      >
        {/* Sat at the bottom, as the chat reads, while the conversation is shorter than the box. */}
        <div
          ref={exchangeContent}
          data-exchange
          className="mt-auto flex min-w-0 shrink-0 flex-col gap-2 pb-2.5"
        >
          <LatestTurn
            threadRef={facts.ref}
            sentMessageId={lastSent?.id ?? null}
            awaitingUser={facts.status === "approval" || facts.status === "input"}
            cwd={cwd}
            workspaceRoot={project?.workspaceRoot}
            resolvedTheme={resolvedTheme}
            skills={skills}
            providers={providers ?? EMPTY_PROVIDERS}
            onOpenFullChat={expand}
            scrollRef={exchange}
            pinned={
              lastSentForPin !== null ? (
                <ExchangePin
                  message={lastSentForPin}
                  chips={chips}
                  threadRef={facts.ref}
                  timestampFormat={timestampFormat}
                />
              ) : null
            }
            renderPin={(message) => (
              <ExchangePin
                message={message}
                chips={chips}
                threadRef={facts.ref}
                timestampFormat={timestampFormat}
              />
            )}
          />
          {/* What the agent waits on you for ends the conversation, as in the chat: the
              approval first, then the question. */}
          {approval !== null ? (
            <BubbleApproval
              key={approval.requestId}
              threadRef={facts.ref}
              approval={approval}
              pendingCount={pending?.approvals.length ?? 1}
              onError={showError}
            />
          ) : null}
          {question.request !== null ? (
            <ComposerBanner.Root placement="floating">
              <ComposerPendingUserInputPanel
                pendingUserInputs={[question.request]}
                disabled={!question.answerable}
                respondingRequestIds={question.responding ? [question.request.requestId] : []}
                answers={question.answers}
                questionIndex={question.questionIndex}
                onToggleOption={question.toggleOption}
                onAdvance={question.advance}
                onDismiss={question.dismiss}
              />
            </ComposerBanner.Root>
          ) : null}
          {/* Work that outlives the turn ends the conversation, as the chat's timeline does. */}
          {backgroundWork !== null ? (
            <BackgroundWorkCard
              presentation={backgroundWork}
              canStop={isStoppable(facts)}
              stopping={state.phase === "stopping"}
              onStop={() => void stop()}
            />
          ) : null}
        </div>
        {/* Pinned to the rule below while the turn scrolls: what is queued behind the agent,
              sitting on the rule, and the way back to the end above. */}
        <div ref={exchangeFooter} className="sticky bottom-0 z-20 shrink-0">
          {awayFromEnd ? (
            <div className="pointer-events-none absolute inset-x-0 bottom-full mb-2.5 flex justify-center">
              <Button
                aria-label="Scroll to end"
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => {
                  const element = exchange.current;
                  if (element === null) return;
                  followingEnd.current = true;
                  element.scrollTo({ top: element.scrollHeight, behavior: "smooth" });
                }}
                className="pointer-events-auto"
                size="xs"
                variant="inverted"
              >
                <ChevronDownIcon className="size-3.5" />
                Scroll to end
              </Button>
            </div>
          ) : null}
          {/* Messages waiting behind the agent's current run, on the rule above the text box. */}
          <QueuedRunsControl
            ref={queuedRuns}
            environmentId={facts.ref.environmentId}
            threadId={facts.ref.threadId}
            placement="docked"
            editingRunId={editing?.runId ?? null}
            onEditQueuedRun={beginEdit}
            onCancelEdit={cancelEdit}
          />
        </div>
      </div>
      {!readOnly ? (
        <AssistantSelectionToolbar
          viewport={exchangeElement}
          threadRef={threadDraftTarget}
          onCite={cite}
        />
      ) : null}
    </>
  );

  // A provider-native subagent takes no messages, as in the full chat: its parent gives it work.
  if (readOnly) {
    return (
      <ReadOnlyBubble
        header={header}
        error={state.phase === "error" ? state.message : null}
        onExpand={expand}
        onClose={onClose}
        onOpenParent={props.onOpenParent}
      />
    );
  }

  return (
    <BubbleComposer
      ref={composer}
      // Sized by the BubbleResizeFrame the world mounts it in.
      width="resizable"
      environmentId={facts.ref.environmentId}
      cwd={cwd}
      provider={provider}
      attachments={attachments}
      text={text}
      onTextChange={setText}
      slashCommands={ARCHIVE_AGENT_COMMANDS}
      onSubmit={(said) => void send(said)}
      onExpand={expand}
      onClose={onClose}
      placeholder={
        editing !== null
          ? "Edit the queued message"
          : !asking
            ? "Message this agent"
            : question.takesText
              ? "Type your own answer"
              : "Pick an answer above"
      }
      inputLabel={
        asking ? `Answer ${facts.title || "this agent"}` : `Message ${facts.title || "this agent"}`
      }
      submitLabel={
        editing !== null
          ? "Save"
          : !asking
            ? "Send"
            : question.progress?.isLastQuestion
              ? "Answer"
              : "Next question"
      }
      speakLabel={asking ? "Speak an answer" : "Speak a message"}
      hint={
        <>
          <Kbd variant="outline">Enter</Kbd> to{" "}
          {editing !== null ? "save" : asking ? "answer" : "send"}
          {steerShortcutLabel !== null ? (
            <>
              <span className="mx-2">·</span>
              <Kbd variant="outline">{steerShortcutLabel}</Kbd> to steer
            </>
          ) : null}
          <span className="mx-2">·</span>
          <Kbd variant="outline">{EXPAND_SHORTCUT}</Kbd> to open full chat
        </>
      }
      error={state.phase === "error" ? state.message : null}
      onError={showError}
      busy={state.phase === "sending" || question.responding}
      busyStatus={
        state.phase === "sending" && attachments.attachments.length > 0 ? "Uploading…" : null
      }
      {...(isStoppable(facts) ? { onStop: () => void stop() } : {})}
      onSteerQueued={(repeat) => queuedRuns.current?.steerNext(repeat) ?? false}
      onEditQueued={(repeat) => queuedRuns.current?.editLatest(repeat) ?? false}
      keptAttachments={queuedRunEdit.existingAttachments}
      onRemoveKeptAttachment={queuedRunEdit.removeExistingAttachment}
      notice={state.phase === "stopping" ? "Stopping…" : null}
      submitBlocked={
        thread === null ||
        (asking && !question.progress?.canAdvance && !(question.takesText && text.trim() !== ""))
      }
      submitReady={asking && question.progress?.canAdvance === true}
      listenOnOpen={listen}
      toolbar={
        model !== null ? (
          <ProviderModelPicker
            {...model.picker}
            size="sm"
            triggerClassName="min-w-13 shrink"
            disabled={state.phase === "sending"}
            triggerSuffix={describeComposerEffort(model.traits, "sm").suffix}
            effortColumn={<ComposerEffortColumn traits={model.traits} />}
          />
        ) : undefined
      }
      header={header}
    />
  );
}

/**
 * The bubble of a provider-native subagent: its header and conversation, with the text box
 * replaced by the line the full chat shows, since the provider runs that conversation.
 */
function ReadOnlyBubble(props: {
  readonly header: ReactNode;
  readonly error: string | null;
  readonly onExpand: () => void;
  readonly onClose: () => void;
  readonly onOpenParent: (() => void) | undefined;
}) {
  const frame = useRef<HTMLDivElement>(null);
  // Focused, so Escape and the open-full-chat keys reach it with no text box to hold focus.
  useLayoutEffect(() => {
    frame.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div
      ref={frame}
      tabIndex={-1}
      data-world-bubble=""
      className="flex w-(--bubble-width) flex-col gap-2 rounded-xl border border-border bg-popover p-2.5 text-popover-foreground shadow-lg outline-none"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          props.onExpand();
        } else if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          // Handled here, so the world's own Escape (closing the chat panel) leaves it alone.
          event.stopPropagation();
          props.onClose();
        }
      }}
    >
      {props.header}
      <div className="flex min-h-8 items-center gap-2">
        <span className="min-w-0 flex-1 truncate pl-1.5 text-xs text-muted-foreground">
          {props.error ?? (
            <>
              Runs on its own
              <span className="mx-2">·</span>
              <Kbd variant="outline">{EXPAND_SHORTCUT}</Kbd> to open full chat
            </>
          )}
        </span>
        {props.onOpenParent ? (
          <Button size="sm" variant="ghost" onClick={props.onOpenParent}>
            <ArrowUpLeftIcon />
            Open parent
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** A family's three shades side by side in a pill: head, body, legs. */
/**
 * An exchange's message, stuck to the top of its box: the reply scrolls under it and fades out
 * beneath it once the box starts above the top.
 */
function ExchangePin(props: {
  readonly message: Pick<ChatMessage, "id" | "text" | "context" | "attachments" | "createdAt">;
  readonly chips: UserMessageChipState;
  readonly threadRef: ScopedThreadRef;
  readonly timestampFormat: TimestampFormat;
}) {
  const message = useMessageWithImagePreviews(props.threadRef.environmentId, props.message);
  // An attachment-only message was sent with a stand-in prompt: there is no text of yours to copy.
  const attachmentOnly = message.text === ATTACHMENT_ONLY_BOOTSTRAP_PROMPT;
  const attachmentCount = message.attachments?.length ?? 0;
  // As the chat shows them: annotation captures belong to their chip, not the grid.
  const images = useMemo(
    () =>
      (message.attachments ?? [])
        .filter(isImageAttachment)
        .filter((image) => !image.name.startsWith("preview-annotation-")),
    [message.attachments],
  );
  const [expandedImage, setExpandedImage] = useState<ExpandedImagePreview | null>(null);
  const forActions = useMemo(
    () => (attachmentOnly ? { ...message, text: "" } : message),
    [attachmentOnly, message],
  );
  // Keyed by message, so the next message you send starts clipped again.
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const expanded = expandedId === message.id;
  const [clipped, setClipped] = useState(false);
  const bubble = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (expanded) return;
    const clip = bubble.current?.querySelector<HTMLElement>(".clamped-message") ?? null;
    if (clip === null) {
      setClipped(false);
      return;
    }
    const measure = () => setClipped(clip.scrollHeight > clip.clientHeight + 1);
    measure();
    return observeResize(clip, measure);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A new message renders a new clip to measure.
  }, [expanded, message]);
  return (
    <div
      data-exchange-pin
      className="group group/pin sticky top-0 z-10 flex flex-col items-end gap-0.5 bg-popover"
    >
      {/* A fractional scroll offset can leak a row of the turn above the pin; this caps it. */}
      <div className="pointer-events-none absolute inset-x-0 bottom-full h-1 bg-popover" />
      <div className="pointer-events-none absolute inset-x-0 top-full hidden h-10 bg-linear-to-b from-popover to-transparent group-data-[stuck]/pin:block" />
      <div
        ref={bubble}
        className="max-w-[85%] rounded-lg bg-message px-3 py-2 break-words text-message-foreground"
        aria-label="Your message"
      >
        {/* A long message stays a pin, not a wall over the reply. */}
        <div className={cn(expanded && "max-h-64 overflow-y-auto")}>
          <RollingSwap swapKey={message.id}>
            {images.length > MESSAGE_IMAGE_GRID_MAX ? (
              <MessageImageStack images={images} onImageExpand={setExpandedImage} />
            ) : images.length > 0 ? (
              <div className="mb-2 grid max-w-[210px] grid-cols-2 gap-2 last:mb-0">
                {images.map((image) => (
                  <UserImageThumbnail
                    key={image.id}
                    image={image}
                    images={images}
                    onImageExpand={setExpandedImage}
                  />
                ))}
              </div>
            ) : null}
            {!attachmentOnly ? (
              <div {...assistantCitationSourceProps(message.id, props.threadRef)}>
                <ClampedUserMessage
                  message={message}
                  chips={props.chips}
                  interactive
                  lines={3}
                  expanded={expanded}
                  onImageExpand={setExpandedImage}
                />
              </div>
            ) : images.length < attachmentCount ? (
              <span className="line-clamp-2">
                {`${attachmentCount} ${attachmentCount === 1 ? "attachment" : "attachments"}`}
              </span>
            ) : null}
          </RollingSwap>
        </div>
        {clipped || expanded ? (
          <div className="mt-1 text-xs">
            <InlineButton
              tone="muted"
              aria-expanded={expanded}
              onClick={() => setExpandedId(expanded ? null : message.id)}
            >
              {expanded ? "Show less" : "Show more"}
            </InlineButton>
          </div>
        ) : null}
      </div>
      <UserMessageActions
        message={forActions}
        environmentId={props.threadRef.environmentId}
        threadId={props.threadRef.threadId}
        timestampFormat={props.timestampFormat}
        // Faint rather than hidden, so the pin shows it has actions.
        className="max-w-[85%] opacity-50"
      />
      {expandedImage !== null ? (
        <ExpandedImageDialog
          key={expandedImageKey(expandedImage)}
          preview={expandedImage}
          onClose={() => setExpandedImage(null)}
        />
      ) : null}
    </div>
  );
}
