import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope, type EnvironmentId } from "@t3tools/contracts";
import { splitFilePathPosition } from "@t3tools/shared/fileLinks";
import type { DragEvent } from "react";

import { toastManager } from "../components/ui/toast";
import { isMacPlatform } from "../lib/utils";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { useEnvironmentScope } from "../state/session";

/**
 * Props that let a file chip be dragged into Finder on the macOS desktop app.
 * Only files in the desktop's own environment can be dragged; elsewhere the
 * props are inert.
 */
export function useNativeFileDrag(
  environmentId: EnvironmentId | null | undefined,
  resolvePath: () => string | Promise<string>,
) {
  const primaryEnvironmentId = useAtomValue(primaryEnvironmentIdAtom);
  const canOperate = useEnvironmentScope(environmentId ?? null, AuthOrchestrationOperateScope);
  const enabled =
    typeof window !== "undefined" &&
    typeof window.desktopBridge?.startFileDrag === "function" &&
    isMacPlatform(navigator.platform) &&
    environmentId != null &&
    environmentId === primaryEnvironmentId &&
    canOperate;
  return {
    draggable: enabled || undefined,
    onDragStart: (event: DragEvent<HTMLElement>) => {
      if (!enabled) return;
      // Electron replaces the HTML drag with a native file drag.
      event.preventDefault();
      event.stopPropagation();
      let released = false;
      const onRelease = () => {
        released = true;
      };
      window.addEventListener("pointerup", onRelease, { once: true });
      void (async () => {
        const { path } = splitFilePathPosition(await resolvePath());
        if (released) return;
        const started = await window.desktopBridge?.startFileDrag?.({ environmentId, path });
        if (!started) throw new Error("The file is unavailable on this Mac.");
      })()
        .catch((error: unknown) => {
          if (released) return;
          toastManager.add({
            type: "error",
            title: "Unable to drag file",
            description: error instanceof Error ? error.message : "An error occurred.",
          });
        })
        .finally(() => window.removeEventListener("pointerup", onRelease));
    },
  };
}
