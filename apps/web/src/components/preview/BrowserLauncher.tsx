import type { ScopedThreadRef } from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { resolveAddressBarInput } from "@t3tools/shared/preview";
import { useState } from "react";

import {
  BROWSER_HISTORY_MAX_ENTRIES_PER_PROJECT,
  removeUrlForThread,
  useThreadRecentHistory,
} from "~/browserHistoryStore";
import { Input } from "~/components/ui/input";
import { toastManager } from "~/components/ui/toast";
import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";

import { openDiscoveredPort } from "./openDiscoveredPort";
import { PreviewEmptyState } from "./PreviewEmptyState";

/**
 * Shown while a thread has no browser tab: picking a server, a recent page, or
 * typing a URL is what creates the first tab.
 */
export function BrowserLauncher({
  threadRef,
  configuredUrls,
}: {
  threadRef: ScopedThreadRef;
  configuredUrls?: ReadonlyArray<string> | undefined;
}) {
  const [draft, setDraft] = useState("");
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const recentEntries = useThreadRecentHistory(threadRef, BROWSER_HISTORY_MAX_ENTRIES_PER_PROJECT);

  const openUrl = async (url: string) => {
    const result = await openDiscoveredPort({ threadRef, url, openPreview });
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: "Unable to open browser",
      description: error instanceof Error ? error.message : "The browser could not be opened.",
    });
  };

  return (
    <PreviewEmptyState
      threadRef={threadRef}
      environmentId={threadRef.environmentId}
      configuredUrls={configuredUrls}
      recentEntries={recentEntries}
      onRemoveRecent={(url) => removeUrlForThread(threadRef, url)}
      onOpenUrl={(url) => void openUrl(url)}
      addressField={
        <form
          onSubmit={(event) => {
            event.preventDefault();
            let url: string;
            try {
              url = resolveAddressBarInput(draft);
            } catch {
              // Empty input or an unsupported scheme; the field keeps the text.
              return;
            }
            void openUrl(url);
          }}
        >
          <Input
            aria-label="Search or enter URL"
            placeholder="Search or enter URL"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </form>
      }
    />
  );
}
