import type { CSSProperties, ReactNode } from "react";

import { RESIZABLE_WIDTH_PROPERTY, useResizableWidth } from "~/hooks/useResizableWidth";

/**
 * The terminal split below a surface type's tabs, resized from its top edge. Place it last in
 * the panel's column; the surface above keeps at least 8rem.
 */
export function RightPanelTerminalDrawer({ children }: { readonly children: ReactNode }) {
  const size = useResizableWidth({
    storageKey: "floripacode:right-panel-terminal-drawer-height",
    defaultWidth: 280,
    minWidth: 120,
    maxWidth: 900,
    edge: "top",
  });
  return (
    <div
      className="relative flex h-(--resizable-width) max-h-[calc(100%-var(--workspace-topbar-height)-8rem)] shrink-0 border-border border-t"
      style={{ [RESIZABLE_WIDTH_PROPERTY]: `${size.width}px` } as CSSProperties}
      data-right-panel-terminal-drawer
    >
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize terminal drawer"
        className="group absolute inset-x-0 -top-1 z-20 h-2 cursor-row-resize select-none"
        {...size.handlers}
      >
        <span
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-transparent transition-colors duration-150 group-hover:bg-border group-active:bg-primary/60"
        />
      </div>
      {children}
    </div>
  );
}
