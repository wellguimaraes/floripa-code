import type { CSSProperties } from "react";

/** Shadow-root overrides that make a Pierre file tree read as part of the app chrome. */
export const PIERRE_TREE_UNSAFE_CSS = `
  :host {
    --trees-bg-override: transparent;
    /* Resolved here, not per element, so the sticky status cell below tints like its row. */
    --trees-selected-bg-override: color-mix(in srgb, var(--trees-fg) 12%, transparent);
    --trees-hover-bg-override: color-mix(in srgb, currentColor 7%, transparent);
    --trees-border-color-override: color-mix(in srgb, currentColor 14%, transparent);
    --trees-font-family-override: var(--font-sans);
    --trees-font-size-override: 0.8125rem;
    /* Rows span the panel edge to edge, square, so the panel's sides frame the selection. */
    --trees-padding-inline-override: 0px;
    --trees-item-margin-x-override: 0px;
    --trees-border-radius-override: 0px;
  }
  /* Smaller than the library's, so folder names lead the row rather than their arrows. */
  svg[data-icon-name='file-tree-icon-chevron'] { width: 12px; height: 12px; }
  svg[data-icon-name='t3-tree-icon-loading'] { opacity: 0.6; }
  /* Names show in full; a long one scrolls the tree sideways instead of middle-truncating. */
  [data-file-tree-virtualized-scroll='true'] { overflow-x: auto; }
  [data-file-tree-virtualized-list='true'] { width: max-content; min-width: 100%; }
  [data-file-tree-virtualized-sticky='true'] { width: max-content; min-width: 100%; }
  [data-item-section='content'],
  [data-truncate-group-container] > div { flex: none; max-width: none; overflow: visible; }
  [data-truncate-container] { overflow: visible; }
  [data-truncate-grid] { display: flex; }
  [data-truncate-marker-cell],
  [data-truncate-content='overflow'] { display: none; }
  /* The git status stays at the panel's right edge while a long name scrolls under it. Rows are
     see-through, so the cell paints the host surface plus the row's hover/selected tint. */
  [data-item-section='git'] {
    position: sticky;
    right: 0;
    z-index: 1;
    background-color: var(--t3-tree-surface);
    background-image: linear-gradient(
      var(--truncate-marker-background-overlay-color),
      var(--truncate-marker-background-overlay-color)
    );
  }
  [data-item-contains-git-change='true'] > [data-item-section='git'] { opacity: 1; }
  [data-item-contains-git-change='true'] > [data-item-section='git'] > span { opacity: 0.5; }
  [data-type='item']::before { z-index: 2; }
  @media (prefers-reduced-motion: no-preference) {
    svg[data-icon-name='t3-tree-icon-loading'] { animation: t3-tree-spin 1s linear infinite; }
  }
  @keyframes t3-tree-spin { to { transform: rotate(360deg); } }
`;

/**
 * Host styles that keep a Pierre tree on the active color scheme and foreground. `surface` is the
 * color behind the tree, which the sticky git status cell paints to cover names under it.
 */
export function pierreTreeStyle(
  colorScheme: "light" | "dark",
  surface = "var(--background)",
): CSSProperties {
  return {
    colorScheme,
    ["--trees-fg-override" as string]: "var(--contrast-foreground)",
    ["--t3-tree-surface" as string]: surface,
  };
}
