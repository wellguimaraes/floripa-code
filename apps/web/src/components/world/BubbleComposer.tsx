import { useAtomValue } from "@effect/atom-react";
import type {
  AssistantCitation,
  ChatAttachment,
  EnvironmentId,
  ServerProvider,
} from "@t3tools/contracts";
import { LoaderIcon, MicIcon, PaperclipIcon, SendHorizontalIcon, SquareIcon } from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  type Ref,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import {
  type ComposerSlashCommand,
  collapseExpandedComposerCursor,
  insertAssistantCitation,
} from "../../composer-logic";
import { useTheme } from "../../hooks/useTheme";
import { copiesSelection, resolveShortcutCommand } from "../../keybindings";
import { primaryServerKeybindingsAtom } from "../../state/server";
import type { AssistantCitationSourceAnchor } from "../../lib/assistantTextSelection";
import { cn, isMacPlatform } from "../../lib/utils";
import {
  collectInlineContextIds,
  inlineContextReferenceReplacement,
  removeInlineContextReference,
} from "../../lib/composerContextReferences";
import { fileContextReference, imageContextReference } from "../../lib/composerContextRecords";
import { ComposerPromptEditor, type ComposerPromptEditorHandle } from "../ComposerPromptEditor";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { shouldHandleComposerAttachmentPaste } from "../chat/composerAttachmentFiles";
import {
  ChipAttachmentRemovalPopover,
  useChipAttachmentRemoval,
} from "../chat/ChipAttachmentRemovalPopover";
import {
  type ComposerCommandItem,
  ComposerCommandMenu,
  composerSuggestionOptionId,
} from "../chat/ComposerCommandMenu";
import { BubbleAttachmentList } from "./BubbleAttachmentList";
import { BUBBLE_BODY_ATTRIBUTE } from "./BubbleResizeFrame";
import type { useBubbleAttachments } from "./useBubbleAttachments";
import { type BubbleSlashCommand, useBubbleSuggestions } from "./useBubbleSuggestions";
import { useVoiceInput, VOICE_INPUT_ENABLED, voiceInputSupported } from "./useVoiceInput";
import { VoiceKeyDialog } from "./VoiceKeyDialog";

/** The suggestion list's full height, and the gap it keeps from the window's edge. */
const MENU_PREFERRED_HEIGHT = 300;
const MENU_VIEWPORT_MARGIN = 12;

const NO_SLASH_COMMANDS: ReadonlyArray<BubbleSlashCommand> = [];

// The mic button held this long is push to talk: letting go ends the take.
const HOLD_TO_TALK_MS = 300;
// Cmd+Shift (Ctrl+Shift off the Mac) held this long with no other key is push to talk,
// so shortcuts that start with those keys still work.
const TALK_KEYS_HOLD_MS = 250;
const MODIFIER_KEYS = new Set(["Meta", "Control", "Shift", "Alt"]);

/**
 * Whether an event started inside a world bubble. A bubble can float over the chat panel and
 * handles its own thread's queue shortcuts, so the chat leaves those keys to it.
 */
export function isInsideWorldBubble(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("[data-world-bubble]") !== null;
}

export interface BubbleComposerHandle {
  readonly focusAtEnd: () => void;
  /** Quotes a message at the caret and opens its comment box. False while the text is locked. */
  readonly cite: (
    citation: AssistantCitation,
    sourceAnchor: AssistantCitationSourceAnchor,
  ) => boolean;
}

/** The caret at the end of the text, counted the way the editor counts it. */
const endOf = (text: string) => collapseExpandedComposerCursor(text, text.length);

/**
 * The parts every world bubble shares: the frame (Escape stops listening or closes, the stop
 * shortcut stops the agent, files drop anywhere on it), the chat's text box with its `@` file, `/` command and `$`
 * skill suggestions, paste and Enter, staged files, the status
 * line, and the attach, voice and send buttons. A bubble adds its own header
 * and extras; change shared behaviour here so both bubbles keep it.
 */
export function BubbleComposer(props: {
  readonly ref?: Ref<BubbleComposerHandle>;
  readonly environmentId: EnvironmentId;
  /** Where the agent works, for `@` file suggestions; null leaves them out. */
  readonly cwd: string | null;
  /** The provider the message goes to, for its `/` commands and `$` skills. */
  readonly provider: ServerProvider | null;
  /** Built-in `/` commands the bubble handles itself, such as `/plan`. */
  readonly slashCommands?: ReadonlyArray<BubbleSlashCommand>;
  readonly onSlashCommand?: (command: ComposerSlashCommand) => void;
  /** False never offers `/` commands or `$` skills; on unless set. */
  readonly commands?: boolean;
  readonly attachments: ReturnType<typeof useBubbleAttachments>;
  readonly text: string;
  readonly onTextChange: (text: string) => void;
  /** Called with the text to send: what was typed, or what was said for a voice command. */
  readonly onSubmit: (text: string) => void;
  /** Cmd/Ctrl+Enter: leave the bubble for the full chat, taking the text along. */
  readonly onExpand?: () => void;
  readonly onClose: () => void;
  /** The stop shortcut (`thread.stop`, Ctrl+C by default): stops the agent's run. */
  readonly onStop?: () => void;
  /** The steer shortcut: sends the next queued message into the run. False leaves the key alone. */
  readonly onSteerQueued?: (repeat: boolean) => boolean;
  /** The edit-queued shortcut, pressed at the start of the text: edits the newest queued message. */
  readonly onEditQueued?: (repeat: boolean) => boolean;
  /** Stored files a queued-message edit keeps, shown before the newly staged ones. */
  readonly keptAttachments?: ReadonlyArray<{
    readonly attachment: ChatAttachment;
    readonly url: string | null;
  }> | null;
  readonly onRemoveKeptAttachment?: (id: string) => void;
  readonly placeholder: string;
  readonly inputLabel: string;
  readonly submitLabel: string;
  readonly speakLabel: string;
  /** The status line when nothing else is going on, such as "Enter to send". */
  readonly hint?: ReactNode;
  /** Owned by the bubble, so its own failures and the composer's share one line. */
  readonly error: string | null;
  readonly onError: (message: string | null) => void;
  /** Sending or starting: inputs lock until it is done. */
  readonly busy: boolean;
  readonly busyStatus?: string | null;
  /** A bubble-level action in progress, shown above everything else. */
  readonly notice?: string | null;
  /** Something besides the text is missing, so sending can't happen yet. */
  readonly submitBlocked?: boolean;
  /** Sending needs no text, such as an answer already picked above. */
  readonly submitReady?: boolean;
  /** Start listening at once and send what was said: a voice command. */
  readonly listenOnOpen?: boolean;
  /** Open with the text selected, so typing replaces it. Off unless set. */
  readonly selectOnOpen?: boolean;
  readonly header: ReactNode;
  /**
   * Slimmer for the manager bubble. Resizable takes `--bubble-width` from a surrounding
   * `BubbleResizeFrame`.
   */
  readonly width?: "narrow" | "resizable";
  /**
   * Resizable makes the text box the frame's body: at least `--bubble-body-height` tall, and
   * still growing with its text up to the usual cap until dragged past it.
   */
  readonly inputHeight?: "fit" | "resizable";
  /** Shown between the staged files and the status line. */
  readonly children?: ReactNode;
  /**
   * Controls under the text, in the same unframed field, beside the attach, voice and send
   * buttons, which move in with them: one box, like the chat composer.
   */
  readonly toolbar?: ReactNode;
}) {
  const { attachments, text, onTextChange, onSubmit, onError, error, busy } = props;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const stopping =
    props.onStop !== undefined &&
    text.trim() === "" &&
    attachments.attachments.length === 0 &&
    props.submitReady !== true;
  const fileInput = useRef<HTMLInputElement>(null);
  const [dropping, setDropping] = useState(false);
  const latestText = useRef(text);
  useEffect(() => {
    latestText.current = text;
  }, [text]);
  const frame = useRef<HTMLDivElement>(null);
  const editor = useRef<ComposerPromptEditorHandle>(null);
  const [cursor, setCursor] = useState(() => endOf(text));
  // Text set from outside the editor (voice, a pick) leaves the caret at its end.
  const replaceText = (next: string, nextCursor = endOf(next)) => {
    latestText.current = next;
    onTextChange(next);
    setCursor(nextCursor);
  };
  // A kept draft picks up at its end. Not selected unless asked: it may be the chat
  // panel's draft too, and one keystroke would replace it.
  const selectOnOpen = props.selectOnOpen === true;
  useEffect(() => {
    if (selectOnOpen) editor.current?.selectAll();
    else editor.current?.focusAtEnd();
  }, [selectOnOpen]);
  // A busy editor is disabled and drops focus; take it back once done, unless it moved on.
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy && document.activeElement === document.body) {
      editor.current?.focusAtEnd();
    }
    wasBusy.current = busy;
  }, [busy]);

  const { resolvedTheme } = useTheme();
  const suggestionListId = useId();
  const suggestions = useBubbleSuggestions({
    environmentId: props.environmentId,
    cwd: props.cwd,
    provider: props.provider,
    slashCommands: props.slashCommands ?? NO_SLASH_COMMANDS,
    onSlashCommand: (command) => props.onSlashCommand?.(command),
    commands: props.commands ?? true,
  });
  // Below the text field when there's room, else above; picked when the list opens so it
  // doesn't jump while narrowing.
  const field = useRef<HTMLDivElement>(null);
  const [menuPlacement, setMenuPlacement] = useState<{
    readonly side: "below" | "above";
    readonly maxHeight: number;
  } | null>(null);
  useLayoutEffect(() => {
    const rect = field.current?.getBoundingClientRect();
    if (!suggestions.open || rect === undefined) {
      setMenuPlacement(null);
      return;
    }
    const below = window.innerHeight - rect.bottom - MENU_VIEWPORT_MARGIN;
    const above = rect.top - MENU_VIEWPORT_MARGIN;
    const side = below >= MENU_PREFERRED_HEIGHT || below >= above ? "below" : "above";
    setMenuPlacement({
      side,
      maxHeight: Math.min(MENU_PREFERRED_HEIGHT, side === "below" ? below : above),
    });
  }, [suggestions.open]);

  const pick = (item: ComposerCommandItem) => {
    const next = suggestions.select(item, latestText.current);
    if (next === null) return;
    const nextCursor = collapseExpandedComposerCursor(next.text, next.cursor);
    replaceText(next.text, nextCursor);
    window.requestAnimationFrame(() => editor.current?.focusAt(nextCursor));
  };

  // Speech lands after whatever was typed; a voice command sends it at the end.
  const typedBeforeVoice = useRef("");
  const withSpeech = (heard: string) =>
    [typedBeforeVoice.current.trimEnd(), heard.trim()].filter((part) => part !== "").join(" ");
  const sendWhenHeard = useRef(false);
  const voice = useVoiceInput(props.environmentId, {
    onText: (heard) => replaceText(withSpeech(heard)),
    onDone: (heard) => {
      if (sendWhenHeard.current && heard.trim() !== "") onSubmit(withSpeech(heard));
    },
    onError,
  });
  const listening = voice.phase === "listening";
  // Set while the mic button or the talk keys are held down.
  const [talkHeld, setTalkHeld] = useState(false);
  // What is going on right now; null when the bubble is idle.
  const status = props.notice
    ? props.notice
    : listening
      ? talkHeld
        ? "Listening… let go to finish"
        : "Listening…"
      : voice.phase === "transcribing"
        ? "Transcribing…"
        : error !== null
          ? error
          : attachments.preparing
            ? "Preparing image…"
            : busy && props.busyStatus
              ? props.busyStatus
              : null;
  const startListening = (sendWhenDone: boolean, hold = false) => {
    if (voice.phase !== "idle") return;
    typedBeforeVoice.current = latestText.current;
    sendWhenHeard.current = sendWhenDone;
    onError(null);
    voice.start({ hold });
  };
  // Drops the take and puts back what was typed before it.
  const dropSpeech = () => {
    voice.cancel();
    setTalkHeld(false);
    replaceText(typedBeforeVoice.current);
    editor.current?.focusAtEnd();
  };
  useImperativeHandle(props.ref, () => ({
    focusAtEnd: () => editor.current?.focusAtEnd(),
    cite: (citation, sourceAnchor) => {
      // Speech rewrites the text as it arrives, which would drop the quote.
      if (editor.current === null || busy || voice.phase !== "idle") return false;
      const current = latestText.current;
      const at = editor.current.readSnapshot().expandedCursor;
      const {
        text: next,
        cursor: end,
        ...inserted
      } = insertAssistantCitation(current, at, citation);
      editor.current.requestCitationComment({
        previousValue: current,
        value: next,
        sourceAnchor,
        ...inserted,
      });
      // No focus here: the comment box takes it, and hands it to the editor when it closes.
      replaceText(next, collapseExpandedComposerCursor(next, end));
      return true;
    },
  }));
  const canTalk = () => voiceInputSupported() && voice.phase === "idle" && !busy;

  // A press on the mic starts listening. Held, letting go ends the take; tapped, the
  // take ends on a pause, or on the next press.
  const micPressedAt = useRef<number | null>(null);
  const releaseMic = () => {
    const pressedAt = micPressedAt.current;
    if (pressedAt === null) return;
    micPressedAt.current = null;
    setTalkHeld(false);
    if (performance.now() - pressedAt >= HOLD_TO_TALK_MS) voice.stop();
    else voice.endOnPause();
  };

  // Holding Cmd+Shift (Ctrl+Shift off the Mac) while the bubble has focus is push to talk.
  const mac = isMacPlatform(navigator.platform);
  const talkKeysLabel = mac ? "⌘⇧" : "Ctrl+Shift";
  const startKeyTalk = useEffectEvent(() => {
    if (!canTalk() || !frame.current?.contains(document.activeElement)) return false;
    setTalkHeld(true);
    startListening(false, true);
    return true;
  });
  const endKeyTalk = useEffectEvent((keep: boolean) => {
    if (!keep) {
      dropSpeech();
      return;
    }
    setTalkHeld(false);
    voice.stop();
  });
  useEffect(() => {
    const talkKeys = (event: KeyboardEvent) =>
      event.shiftKey &&
      !event.altKey &&
      (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey);
    let timer: number | undefined;
    let talking = false;
    const disarm = () => {
      window.clearTimeout(timer);
      timer = undefined;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      disarm();
      if (talking) {
        // Any other key makes it a shortcut, not speech.
        if (MODIFIER_KEYS.has(event.key)) return;
        talking = false;
        endKeyTalk(false);
        return;
      }
      if (event.repeat || !MODIFIER_KEYS.has(event.key) || !talkKeys(event)) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        talking = startKeyTalk();
      }, TALK_KEYS_HOLD_MS);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (talkKeys(event)) return;
      disarm();
      if (!talking) return;
      talking = false;
      endKeyTalk(true);
    };
    // Keys let go in another window never come back as keyup.
    const onBlur = () => {
      disarm();
      if (!talking) return;
      talking = false;
      endKeyTalk(true);
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      disarm();
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [mac]);
  const listenOnOpen = useEffectEvent(() => {
    if (props.listenOnOpen) startListening(true);
  });
  useEffect(() => {
    listenOnOpen();
  }, []);

  // Staged files get a chip at the caret, as in the chat composer, so the text can say
  // which one it means.
  const attach = async (files: ReadonlyArray<File>) => {
    if (files.length === 0) return;
    onError(null);
    const { staged, error: failure } = await attachments.add(files);
    const references = staged.map((attachment) =>
      attachment.type === "file"
        ? fileContextReference(attachment)
        : imageContextReference(attachment),
    );
    if (references.length > 0) {
      const current = latestText.current;
      const at = editor.current?.readSnapshot().expandedCursor ?? current.length;
      const edit = inlineContextReferenceReplacement(current, { start: at, end: at }, references);
      const next = `${current.slice(0, edit.start)}${edit.text}${current.slice(edit.end)}`;
      const nextCursor = collapseExpandedComposerCursor(next, edit.start + edit.text.length);
      replaceText(next, nextCursor);
      window.requestAnimationFrame(() => editor.current?.focusAt(nextCursor));
    }
    if (failure !== null) onError(failure);
  };

  // Removing a file from the shelf takes its chips out of the text with it.
  const removeAttachment = (id: string) => {
    const attachment = attachments.attachments.find((candidate) => candidate.id === id);
    attachments.remove(id);
    if (attachment === undefined) return;
    const reference =
      attachment.type === "image"
        ? imageContextReference(attachment)
        : fileContextReference(attachment);
    const current = latestText.current;
    const next = removeInlineContextReference(current, reference.contextId).prompt;
    if (next !== current) replaceText(next);
  };

  // Unlike the chat composer, a deleted chip leaves its file on the shelf, so both kinds ask.
  const chipRemoval = useChipAttachmentRemoval({
    attachments: attachments.attachments.map((attachment) => ({
      id: attachment.id,
      contextId: (attachment.type === "image"
        ? imageContextReference(attachment)
        : fileContextReference(attachment)
      ).contextId,
      name: attachment.name,
    })),
    onRemove: (ids) => {
      for (const id of ids) attachments.remove(id);
    },
    onSettled: () => editor.current?.focus(),
  });

  const actions = (
    <>
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          void attach(Array.from(event.target.files ?? []));
          event.target.value = "";
        }}
      />
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Attach files"
        title="Attach files"
        disabled={busy}
        onClick={() => fileInput.current?.click()}
      >
        <PaperclipIcon />
      </Button>
      {VOICE_INPUT_ENABLED ? (
        <Button
          variant={listening ? "destructive" : "ghost"}
          size="icon-sm"
          aria-label={
            !voiceInputSupported()
              ? "Voice input isn't available here"
              : listening
                ? "Stop listening"
                : props.speakLabel
          }
          title={
            listening
              ? "Stop listening"
              : `${props.speakLabel} (hold to talk, or hold ${talkKeysLabel})`
          }
          aria-pressed={listening}
          disabled={!voiceInputSupported() || voice.phase === "transcribing" || busy}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            if (listening) {
              voice.stop();
              return;
            }
            if (!canTalk()) return;
            // Letting go outside the button still ends the take.
            event.currentTarget.setPointerCapture(event.pointerId);
            micPressedAt.current = performance.now();
            setTalkHeld(true);
            startListening(false, true);
          }}
          onPointerUp={releaseMic}
          onPointerCancel={releaseMic}
          onClick={(event) => {
            // Pointers are handled on press; this is Enter or Space on the focused button.
            if (event.detail !== 0) return;
            if (listening) voice.stop();
            else startListening(false);
          }}
        >
          {voice.phase === "transcribing" ? (
            <LoaderIcon className="animate-spin" />
          ) : listening ? (
            <SquareIcon className="fill-white text-white" />
          ) : (
            <MicIcon />
          )}
        </Button>
      ) : null}
      {/* One solid button for both: it stops a running agent while there is nothing to send. */}
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              className={cn(
                "flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full shadow-xs transition-colors duration-150 enabled:inset-shadow-control-highlight active:inset-shadow-control-pressed active:shadow-none disabled:pointer-events-none disabled:opacity-64 disabled:shadow-none sm:size-7 [&_svg]:pointer-events-none [&_svg]:size-3.5",
                stopping
                  ? "bg-destructive text-white shadow-destructive/24 hover:bg-destructive/90"
                  : "bg-message-action text-message-action-foreground shadow-message-action/24 hover:bg-message-action-hover",
              )}
              aria-label={stopping ? "Stop this run" : props.submitLabel}
              disabled={
                stopping
                  ? false
                  : (text.trim() === "" &&
                      attachments.attachments.length === 0 &&
                      props.submitReady !== true) ||
                    attachments.preparing ||
                    busy ||
                    props.submitBlocked === true
              }
              onClick={() => (stopping ? props.onStop?.() : onSubmit(text))}
            >
              {stopping ? (
                <SquareIcon className="fill-current" />
              ) : busy ? (
                <LoaderIcon className="animate-spin" />
              ) : (
                <SendHorizontalIcon />
              )}
            </button>
          }
        />
        <TooltipPopup side="top">{stopping ? "Stop this run" : props.submitLabel}</TooltipPopup>
      </Tooltip>
    </>
  );

  return (
    <div
      ref={frame}
      // Focusable, so a click anywhere in the bubble keeps the keyboard here and Escape still works.
      tabIndex={-1}
      data-world-bubble=""
      className={cn(
        "flex w-108 flex-col gap-2 rounded-xl border border-border bg-popover p-2.5 outline-none",
        props.width === "narrow" && "w-96",
        props.width === "resizable" && "w-(--bubble-width)",
        "text-popover-foreground shadow-lg",
        dropping && "border-primary",
      )}
      // Caught before the text editor, which would take Shift+Enter as a new line.
      onKeyDownCapture={(event) => {
        if (props.onSteerQueued === undefined && props.onEditQueued === undefined) return;
        if (event.nativeEvent.isComposing) return;
        const composerFocus =
          event.target instanceof Element &&
          event.target.closest('[data-testid="composer-editor"]') !== null;
        const command = resolveShortcutCommand(event.nativeEvent, keybindings, {
          context: { composerFocus },
        });
        if (command === "thread.steerQueuedMessage") {
          if (!props.onSteerQueued?.(event.repeat)) return;
        } else if (command === "thread.editQueuedMessage") {
          // Anywhere else in the text the key keeps moving the caret, as in the chat.
          const range = editor.current?.readSelectionRange();
          if (range === undefined || range.start !== 0 || range.end !== 0) return;
          if (!props.onEditQueued?.(event.repeat)) return;
        } else {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
      }}
      onKeyDown={(event) => {
        if (
          props.onStop !== undefined &&
          !event.nativeEvent.isComposing &&
          resolveShortcutCommand(event.nativeEvent, keybindings) === "thread.stop" &&
          !copiesSelection(event.nativeEvent)
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) props.onStop();
          return;
        }
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        // The text editor (ProseMirror) prevents every Escape; its menus also stop the event,
        // so one that gets here from the editor was not used.
        const fromEditor = event.target instanceof Element && event.target.closest(".ProseMirror");
        if (event.defaultPrevented && !fromEditor) return;
        // Popups rendered elsewhere (pickers, selects, dialogs) close themselves on Escape.
        if (!event.currentTarget.contains(event.target as Node)) return;
        event.preventDefault();
        // Handled here, so the world's own Escape (closing the chat panel) leaves it alone.
        event.stopPropagation();
        // While listening, Escape drops the take and puts back what was typed before it.
        if (listening) {
          micPressedAt.current = null;
          dropSpeech();
          return;
        }
        props.onClose();
      }}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setDropping(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false);
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDropping(false);
        void attach(Array.from(event.dataTransfer.files));
      }}
    >
      {props.header}
      <ChipAttachmentRemovalPopover removal={chipRemoval} />
      <BubbleAttachmentList
        kept={props.keptAttachments ?? []}
        attachments={attachments.attachments}
        disabled={busy}
        onRemoveKept={props.onRemoveKeptAttachment}
        onRemove={removeAttachment}
      />
      {/* Above the rest of the bubble, whose picker icons stack at z-30, so the list covers them. */}
      <div ref={field} className="relative z-40">
        {/* Unframed: the bubble is the field, and its text lines up with the hints below, both
            inset a little from the bubble's edge. The right padding holds the editor's -m-1
            overhang, which would otherwise scroll this box sideways. */}
        {/* Resizable, this box scrolls the text instead of the editor, so it can stand taller
            than its text; a press in the empty part below the text still lands in the editor. */}
        <div
          {...(props.inputHeight === "resizable" && { [BUBBLE_BODY_ATTRIBUTE]: "" })}
          className={cn(
            "py-1 pr-1 pl-1.5",
            props.inputHeight === "resizable" &&
              "min-h-(--bubble-body-height) max-h-[max(10.5rem,var(--bubble-body-height))] cursor-text overflow-y-auto",
          )}
          onMouseDown={(event) => {
            if (props.inputHeight !== "resizable" || event.target !== event.currentTarget) return;
            event.preventDefault();
            editor.current?.focusAtEnd();
          }}
        >
          <ComposerPromptEditor
            editorRef={editor}
            value={text}
            cursor={cursor}
            richTextEnabled
            contextRecords={attachments.records}
            skills={props.provider?.skills ?? []}
            disabled={busy}
            placeholder={props.placeholder}
            ariaLabel={props.inputLabel}
            suggestionListId={suggestionListId}
            activeSuggestionId={
              suggestions.activeItem === null
                ? undefined
                : composerSuggestionOptionId(suggestionListId, suggestions.activeItem.id)
            }
            className={cn(
              "min-h-12",
              props.inputHeight === "resizable" ? "max-h-none" : "max-h-40 overflow-y-auto",
            )}
            onChange={(nextValue, nextCursor, expandedCursor, besideChip, contextIds) => {
              const previouslyReferenced = new Set(collectInlineContextIds(latestText.current));
              latestText.current = nextValue;
              onTextChange(nextValue);
              setCursor(nextCursor);
              suggestions.textChanged(nextValue, expandedCursor, besideChip);
              if (error !== null) onError(null);
              chipRemoval.chipsChanged(
                previouslyReferenced,
                new Set(contextIds),
                () => editor.current?.readCaretRect() ?? null,
              );
            }}
            onCommandKeyDown={(key, event) => {
              if (event.isComposing) return false;
              if (key === "Escape" && chipRemoval.open) {
                chipRemoval.dismiss();
                return true;
              }
              if (suggestions.open) {
                if (key === "Escape") {
                  suggestions.dismiss();
                  return true;
                }
                if ((key === "ArrowUp" || key === "ArrowDown") && suggestions.items.length > 0) {
                  suggestions.moveHighlight(key);
                  return true;
                }
                if (
                  (key === "Enter" || key === "Tab") &&
                  !event.shiftKey &&
                  suggestions.activeItem
                ) {
                  pick(suggestions.activeItem);
                  return true;
                }
              }
              if (key !== "Enter" || event.shiftKey) return false;
              if ((event.metaKey || event.ctrlKey) && props.onExpand) props.onExpand();
              else onSubmit(latestText.current);
              return true;
            }}
            onCitationSubmitAndSend={() => onSubmit(latestText.current)}
            onPaste={(event) => {
              const files = Array.from(event.clipboardData.files);
              const plainText = event.clipboardData.getData("text/plain");
              if (!shouldHandleComposerAttachmentPaste({ files, plainText })) return;
              event.preventDefault();
              void attach(files);
            }}
          />
        </div>
        {/* Outside the scrolling text box, so long text never scrolls it away. */}
        {props.toolbar !== undefined ? (
          <div className="-mr-1 ml-0.5 mt-1 flex items-center gap-1">
            <div className="min-w-0 flex-1">{props.toolbar}</div>
            {actions}
          </div>
        ) : null}
        {suggestions.open && menuPlacement !== null ? (
          // Floats over the bubble from the text field, inside the bubble so it moves with it
          // and clicks on it count as inside.
          <div
            className={cn(
              "absolute inset-x-0 overflow-hidden rounded-xl border border-border bg-popover shadow-lg",
              "[&_[data-composer-command-drawer]]:max-h-(--menu-max-height) [&_[data-composer-command-drawer]]:pb-0 [&_[data-composer-command-drawer]]:before:hidden",
              menuPlacement.side === "below" ? "top-full mt-1" : "bottom-full mb-1",
            )}
            style={{ "--menu-max-height": `${menuPlacement.maxHeight}px` } as CSSProperties}
          >
            <ComposerCommandMenu
              listId={suggestionListId}
              items={suggestions.items}
              resolvedTheme={resolvedTheme}
              isLoading={suggestions.isLoading}
              triggerKind={suggestions.trigger?.kind ?? null}
              activeItemId={suggestions.activeItem?.id ?? null}
              onHighlightedItemChange={suggestions.highlightItem}
              onSelect={pick}
            />
          </div>
        ) : null}
      </div>
      {props.children}
      {props.toolbar !== undefined ? (
        status !== null ? (
          <span className="truncate pl-1.5 text-xs text-muted-foreground">{status}</span>
        ) : null
      ) : (
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate pl-1.5 text-xs text-muted-foreground">
            {status ?? props.hint}
          </span>
          {actions}
        </div>
      )}
      {voice.keyPrompt !== null ? (
        <VoiceKeyDialog
          environmentId={props.environmentId}
          reason={voice.keyPrompt}
          onClose={voice.dismissKeyPrompt}
          onSaved={voice.keySaved}
        />
      ) : null}
    </div>
  );
}
