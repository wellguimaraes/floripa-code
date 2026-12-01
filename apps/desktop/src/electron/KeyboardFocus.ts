import type * as Electron from "electron";

/**
 * Whether typed input reaches `contents`. Use this instead of comparing with
 * `webContents.getFocusedWebContents()`: while a window is focused, every
 * `<webview>` guest in it reports `isFocused()`, so Electron answers with the
 * newest browser tab no matter which tab, or which part of the app, the user
 * is typing in. Only the contents that really has focus keeps a focused frame.
 */
export const hasKeyboardFocus = (contents: Electron.WebContents): boolean =>
  !contents.isDestroyed() && contents.isFocused() && contents.focusedFrame !== null;
