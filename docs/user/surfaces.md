# Surfaces

The panel beside a chat holds its surfaces: browser tabs, terminals, pull
requests, the diff, files, and devices. They belong to the checkout the thread
works in, not to the thread. Every agent working in the same worktree, or in
the project's own folder when it has no worktree, sees the same browser tabs
and terminals, and so does every client connected to that server.

## Switch between surfaces

The rail on the panel's right edge lists the surface types with how many tabs
each has open. Choose a type to see its tabs; choose it again to hide the
panel. The rail stays visible while the panel is hidden. `mod+alt+1` through
`mod+alt+6` pick a type from top to bottom, and `mod+t` opens a new tab of the
type on screen. Closing a type's last tab keeps that type open, empty, with a
button to open another. Diff is a single view with no tabs; it opens when you
choose its type. Files shows the worktree's file tree until you open a file.

## Keep a terminal below a surface

Press `mod+j`, or choose **Toggle terminal drawer** at the top of the panel, to
split a terminal below the surface you are looking at. Each surface type has
its own: every browser tab shares one, and the diff has another. Toggle it again
to hide it; whatever runs in it keeps running. To end it, exit the shell or press
`mod+w` with the terminal focused. When the panel is hidden or already shows
terminals, `mod+j` shows or hides the Terminal type instead.

## Jump to definitions in files

In a TypeScript, JavaScript, or Go file, hover a symbol to see its type and
documentation, and `Cmd`+click (`Ctrl`+click on Windows and Linux) it to open
where it is defined. When there are several definitions, pick one from the
list. Definitions in dependencies, such as `node_modules` typings or the Go
module cache, open read-only.

The server reads saved files, so lookups pause while a file has unsaved
changes. The first lookup in a project starts a language server and can take a
few seconds in a large repository; it stops again after ten idle minutes.
TypeScript uses the project's own TypeScript 7 when it has one, otherwise the
copy that ships with Floripa Code. Go needs `gopls` on the server's machine:
`go install golang.org/x/tools/gopls@latest`.

## Agents in the worktree

Choose a thread in the sidebar in Traditional mode or an agent on the map in
World mode. Threads in the same worktree share the panel. Use the worktree
menu in the chat header to jump to another worktree in the project.

## Collapse the chat

Press `mod+\` to let surfaces fill the workspace. Press it again to bring
the chat back. In Traditional mode, you can also use **Maximize panel** and
**Restore panel size** while the panel is open. In World mode, use the button
at the top left of the chat frame.

## What changes when an agent leaves

Archiving or deleting a thread closes the worktree's terminals and browser tabs
only when no other agent in that worktree is left, settled ones included.
Settling a thread closes the worktree's idle shells once every agent in it has
settled, except in the project's own folder. A terminal running a command,
such as a dev server, stays until you close it.
