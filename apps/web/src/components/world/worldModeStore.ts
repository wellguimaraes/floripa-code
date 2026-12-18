import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { ProjectScript } from "@t3tools/contracts";

import { resolveStorage } from "../../lib/storage";

export type ViewMode = "world" | "traditional";

interface WorldModeState {
  /** The layout to use whenever the window has room for both choices. */
  readonly mode: ViewMode;
  readonly setMode: (mode: ViewMode) => void;
  /** Whether the map is mounted, including while Settings covers it. */
  readonly shown: boolean;
  /** Whether the new-agent shortcut's project picker is open; the world shows it. */
  readonly pickingProject: boolean;
  readonly setPickingProject: (picking: boolean) => void;
  /**
   * Archives the agent whose chat is open the world's way: its saucer exit, then the chat
   * moves to the agent opened before it in that worktree, or closes. Set while the world shows
   * that agent.
   */
  readonly archiveChatAgent: (() => Promise<void>) | null;
  readonly setArchiveChatAgent: (archive: (() => Promise<void>) | null) => void;
  /** The latest ask to frame an agent's island; each ask is new, so repeats fly again. */
  readonly islandFocusRequest: { readonly threadKey: string } | null;
  readonly focusIslandOf: (threadKey: string) => void;
  /** An agent whose chat the world just opened; its composer takes focus once it shows. */
  readonly chatFocusRequest: { readonly threadKey: string } | null;
  readonly focusChatOf: (threadKey: string) => void;
  readonly clearChatFocusRequest: () => void;
  /**
   * A script an island's "Run script" picked, waiting for its agent's chat to open and run it in
   * that agent's terminal. `remember` makes a saved command the project's one-click action.
   */
  readonly scriptRun: {
    readonly threadKey: string;
    readonly script: ProjectScript;
    readonly remember: boolean;
  } | null;
  readonly requestScriptRun: (threadKey: string, script: ProjectScript, remember: boolean) => void;
  readonly clearScriptRun: () => void;
  readonly setShown: (shown: boolean) => void;
}

/** The world's view state, per viewer, so it lives in this browser only. */
export const useWorldModeStore = create<WorldModeState>()(
  persist(
    (set) => ({
      shown: false,
      mode: "world",
      setMode: (mode) => set({ mode }),
      pickingProject: false,
      setPickingProject: (pickingProject) => set({ pickingProject }),
      archiveChatAgent: null,
      setArchiveChatAgent: (archiveChatAgent) => set({ archiveChatAgent }),
      islandFocusRequest: null,
      focusIslandOf: (threadKey) => set({ islandFocusRequest: { threadKey } }),
      chatFocusRequest: null,
      focusChatOf: (threadKey) => set({ chatFocusRequest: { threadKey } }),
      clearChatFocusRequest: () => set({ chatFocusRequest: null }),
      scriptRun: null,
      requestScriptRun: (threadKey, script, remember) =>
        set({ scriptRun: { threadKey, script, remember } }),
      clearScriptRun: () => set({ scriptRun: null }),
      setShown: (shown) => set({ shown }),
    }),
    {
      name: "floripacode:world-mode:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({ mode: state.mode }),
    },
  ),
);
