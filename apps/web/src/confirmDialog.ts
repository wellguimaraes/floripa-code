import type { ConfirmDialogOptions, ConfirmDialogVariant } from "@t3tools/contracts";

/**
 * An anchored confirmation opens as a popover beside the element that asked for it (the
 * button the user clicked) instead of a dialog over the whole window.
 */
export type ThemedConfirmDialogOptions = ConfirmDialogOptions & {
  readonly anchor?: Element | null;
  /** Shows a checkbox with this label; its value comes back as `remember`. */
  readonly rememberLabel?: string;
  readonly worktreeName?: string;
};

export type ConfirmDialogResult = {
  readonly confirmed: boolean;
  readonly remember: boolean;
};

type ConfirmationRequest = {
  readonly message: string;
  readonly variant: ConfirmDialogVariant;
  readonly anchor: Element | null;
  readonly rememberLabel: string | null;
  readonly worktreeName: string | null;
};

export type ConfirmDialogState =
  | { readonly status: "idle" }
  | ({ readonly status: "confirming" } & ConfirmationRequest)
  | ({ readonly status: "closing" } & ConfirmationRequest);

type PendingConfirmation = ConfirmationRequest & {
  readonly resolve: (result: ConfirmDialogResult) => void;
};

const idleState: ConfirmDialogState = { status: "idle" };
let state: ConfirmDialogState = idleState;
let activeConfirmation: PendingConfirmation | null = null;
let queuedConfirmations: PendingConfirmation[] = [];
let registeredHostCount = 0;
const listeners = new Set<() => void>();

function publish(next: ConfirmDialogState): void {
  state = next;
  for (const listener of listeners) {
    listener();
  }
}

function resolvePendingConfirmations(confirmed: boolean): void {
  const result = { confirmed, remember: false };
  activeConfirmation?.resolve(result);
  for (const confirmation of queuedConfirmations) {
    confirmation.resolve(result);
  }
  activeConfirmation = null;
  queuedConfirmations = [];
}

function confirmingState(pending: PendingConfirmation): ConfirmDialogState {
  return {
    status: "confirming",
    message: pending.message,
    variant: pending.variant,
    anchor: pending.anchor,
    rememberLabel: pending.rememberLabel,
    worktreeName: pending.worktreeName,
  };
}

export function readConfirmDialogState(): ConfirmDialogState {
  return state;
}

export function subscribeConfirmDialog(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Registers the renderer host that can present themed confirmations. The
 * returned cleanup function also cancels any request left without a host.
 */
export function registerConfirmDialogHost(): () => void {
  registeredHostCount += 1;
  let registered = true;

  return () => {
    if (!registered) return;
    registered = false;
    registeredHostCount = Math.max(0, registeredHostCount - 1);

    if (registeredHostCount === 0) {
      resolvePendingConfirmations(false);
      publish(idleState);
    }
  };
}

/**
 * Requests a themed confirmation when a host is mounted. An undefined result
 * means no themed host is currently available.
 */
export function requestConfirmDialog(
  message: string,
  options?: ThemedConfirmDialogOptions,
): Promise<boolean> | undefined {
  return requestConfirmChoice(message, options)?.then((result) => result.confirmed);
}

/** Like `requestConfirmDialog`, also reporting the `rememberLabel` checkbox. */
export function requestConfirmChoice(
  message: string,
  options?: ThemedConfirmDialogOptions,
): Promise<ConfirmDialogResult> | undefined {
  if (registeredHostCount === 0) return undefined;

  const confirmation = new Promise<ConfirmDialogResult>((resolve) => {
    const pending = {
      message,
      variant: options?.variant ?? "default",
      anchor: options?.anchor ?? null,
      rememberLabel: options?.rememberLabel ?? null,
      worktreeName: options?.worktreeName ?? null,
      resolve,
    } satisfies PendingConfirmation;
    if (activeConfirmation || state.status === "closing") {
      queuedConfirmations.push(pending);
      return;
    }

    activeConfirmation = pending;
    publish(confirmingState(pending));
  });

  return confirmation;
}

/** True while a confirmation is shown, closing, or waiting to be shown. */
export function isConfirmDialogActive(): boolean {
  return state.status !== "idle" || activeConfirmation !== null || queuedConfirmations.length > 0;
}

export function respondToConfirmDialog(confirmed: boolean, remember = false): void {
  if (state.status !== "confirming" || !activeConfirmation) return;

  const confirmation = activeConfirmation;
  activeConfirmation = null;
  confirmation.resolve({ confirmed, remember });
  publish({ ...state, status: "closing" });
}

export function completeConfirmDialogClose(): void {
  if (state.status !== "closing") return;

  const next = queuedConfirmations.shift();
  if (!next) {
    publish(idleState);
    return;
  }

  activeConfirmation = next;
  publish(confirmingState(next));
}

export function resetConfirmDialogForTests(): void {
  resolvePendingConfirmations(false);
  registeredHostCount = 0;
  publish(idleState);
  listeners.clear();
}
