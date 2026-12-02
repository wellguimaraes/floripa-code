import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { threadSupportsProviderHandoff } from "@t3tools/client-runtime/state/thread-workflows";
import type {
  ModelSelection,
  OrchestrationV2ThreadProjection,
  ProviderInstanceId,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useMemo } from "react";

import { useComposerDraftStore, useEffectiveComposerModelState } from "../../composerDraftStore";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import {
  getCustomModelOptionsByInstance,
  resolveAppModelSelectionForInstance,
} from "../../modelSelection";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  sortProviderInstanceEntries,
} from "../../providerInstances";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { useServerConfigs } from "../../state/entities";
import {
  deriveLockedProvider,
  getStartedThreadModelChangeBlockReason,
  resolveComposerProviderSelection,
} from "../ChatView.logic";
import {
  getComposerPromptInjectionState,
  getComposerProviderState,
  resolveComposerTraitsSelection,
} from "../chat/composerProviderState";

/**
 * A thread's model and effort as the full chat picks them: read from and written to the
 * thread's composer draft, which the chat shares, so a pick in either shows in both and the
 * next message from either is sent with it. Null until the provider catalog names the
 * thread's provider.
 */
export function useBubbleModel(input: {
  readonly threadRef: ScopedThreadRef;
  readonly thread: EnvironmentThreadShell | null;
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly project: EnvironmentProject | null;
  readonly prompt: string;
  readonly onPromptChange: (prompt: string) => void;
  /** A pick the thread cannot take, such as another provider once it has started. */
  readonly onBlocked: (message: string) => void;
}) {
  const { threadRef, thread, project } = input;
  const providers =
    useServerConfigs().get(threadRef.environmentId)?.providers ?? EMPTY_SERVER_PROVIDERS;
  const settings = useEnvironmentSettings(threadRef.environmentId);
  const activeProvider = useComposerDraftStore(
    (store) => store.getComposerDraft(threadRef)?.activeProvider ?? null,
  );
  const entries = useMemo(
    () =>
      sortProviderInstanceEntries(
        applyProviderInstanceSettings(deriveProviderInstanceEntries(providers), settings),
      ),
    [providers, settings],
  );
  const projectModelSelection = useMemo(
    () =>
      resolveProjectSettings(settings, project?.id ?? null, project ?? undefined).settings
        .defaultModelSelection,
    [project, settings],
  );
  const handoff = useMemo(
    () => threadSupportsProviderHandoff(input.projection),
    [input.projection],
  );
  // A thread that can hand off to another provider is not locked to its own, as in the chat.
  const lockedProvider = handoff
    ? null
    : deriveLockedProvider({
        thread,
        selectedProvider: activeProvider,
        threadProvider:
          thread?.modelSelection.instanceId ?? projectModelSelection?.instanceId ?? null,
        providers,
      });
  const { selectedProviderEntry, requestedDriverKind, lockedContinuationGroupKey } = useMemo(
    () =>
      resolveComposerProviderSelection({
        entries,
        candidateInstanceIds: [
          activeProvider,
          thread?.runtime?.providerInstanceId,
          thread?.modelSelection.instanceId,
          projectModelSelection?.instanceId,
        ],
        lockedProvider,
        lockedInstanceId: thread?.runtime?.providerInstanceId ?? thread?.modelSelection.instanceId,
      }),
    [activeProvider, entries, lockedProvider, projectModelSelection?.instanceId, thread],
  );
  const provider = selectedProviderEntry?.driverKind ?? requestedDriverKind;
  const instanceId = selectedProviderEntry?.instanceId;
  const { modelOptions, selectedModel } = useEffectiveComposerModelState({
    threadRef,
    providers,
    selectedProvider: provider,
    selectedInstanceId: instanceId,
    threadModelSelection: thread?.modelSelection,
    projectModelSelection,
    settings,
  });

  const modelOptionsByInstance = useMemo(
    () => getCustomModelOptionsByInstance(settings, providers, instanceId, selectedModel),
    [instanceId, providers, selectedModel, settings],
  );

  if (thread === null || selectedProviderEntry === undefined || instanceId === undefined)
    return null;

  const optionsForInstance = modelOptions?.[instanceId];
  // What goes out with the next message, prompt-injected effort (ultrathink) applied.
  const modelSelection: ModelSelection = createModelSelection(
    instanceId,
    selectedModel,
    getComposerProviderState({
      provider,
      model: selectedModel,
      models: selectedProviderEntry.models,
      promptInjectionState: getComposerPromptInjectionState(input.prompt),
      modelOptions: optionsForInstance,
      planModeEnabled: settings.planModeEnabled,
    }).modelOptionsForDispatch,
  );
  const traits = resolveComposerTraitsSelection({
    provider,
    instanceId,
    threadRef,
    model: selectedModel,
    models: selectedProviderEntry.models,
    modelOptions: optionsForInstance,
    prompt: input.prompt,
    onPromptChange: input.onPromptChange,
    planModeEnabled: settings.planModeEnabled,
  });

  // The chat's own rules for a model change (ChatView's onProviderModelSelect).
  /** Applies a pick; false when the thread cannot take it. */
  const pick = (nextInstanceId: ProviderInstanceId, model: string): boolean => {
    const resolvedModel = resolveAppModelSelectionForInstance(
      nextInstanceId,
      settings,
      providers,
      model,
    );
    if (!resolvedModel) return false;
    const store = useComposerDraftStore.getState();
    // This model's own remembered options; without any, it starts from its default.
    const remembered = store.stickyOptionsByModelByProvider[nextInstanceId]?.[resolvedModel];
    const next: ModelSelection =
      remembered !== undefined && remembered.length > 0
        ? { instanceId: nextInstanceId, model: resolvedModel, options: [...remembered] }
        : { instanceId: nextInstanceId, model: resolvedModel };
    const blocked = getStartedThreadModelChangeBlockReason({
      providers,
      hasStartedSession: thread.runtime !== null,
      supportsProviderSwitchingViaHandoff: handoff,
      currentModelSelection: thread.modelSelection,
      currentProviderInstanceId: thread.runtime?.providerInstanceId ?? null,
      nextModelSelection: next,
    });
    if (blocked) {
      input.onBlocked(blocked.title);
      return false;
    }
    store.setModelSelection(threadRef, next, { explicit: true, replaceOptions: true });
    store.setStickyModelSelection(next);
    return true;
  };

  return {
    picker: {
      activeInstanceId: instanceId,
      model: selectedModel,
      lockedProvider,
      lockedContinuationGroupKey,
      instanceEntries: entries,
      modelOptionsByInstance,
      onInstanceModelChange: pick,
    },
    traits,
    modelSelection,
  };
}
