import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ProjectId, ScopedThreadRef, ThreadWorkspaceDestination } from "@t3tools/contracts";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { FolderXIcon } from "lucide-react";
import { useState } from "react";

import { useScratchProject } from "../../hooks/useScratchProject";
import { readLocalApi } from "../../localApi";
import { useProject, useProjects, useThreadShell } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { filesystemEnvironment } from "../../state/filesystem";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import {
  closeThreadWorkspaceDialog,
  openThreadWorkspaceDialog,
  threadWorkspaceDialogAtom,
  type ThreadWorkspaceDialogRequest,
} from "../../state/threadWorkspace";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Radio, RadioGroup } from "../ui/radio-group";
import { toastManager } from "../ui/toast";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

/**
 * The composer notice for a thread whose folder is gone. It offers a new folder (the
 * project's, when the thread uses the project folder), or continuing without a project.
 */
export function missingWorkspaceBannerItem(input: {
  readonly thread: ScopedThreadRef;
  readonly path: string;
  /** The thread uses its project's folder, so a new folder changes the project. */
  readonly changeProject: boolean;
  readonly canMove: boolean;
  readonly checking: boolean;
  readonly onCheck: () => void;
}): ComposerBannerStackItem {
  const { thread } = input;
  return {
    id: `missing-workspace:${thread.threadId}`,
    variant: "warning",
    icon: <FolderXIcon />,
    title: "Workspace folder missing",
    description: <code className="break-all">{input.path}</code>,
    actions: (
      <>
        {input.canMove ? (
          <>
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                openThreadWorkspaceDialog(
                  thread,
                  input.changeProject ? "project-directory" : "directory",
                )
              }
            >
              {input.changeProject ? "Change project folder" : "Choose folder"}
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => openThreadWorkspaceDialog(thread, "scratch")}
            >
              Continue without project
            </Button>
          </>
        ) : null}
        <Button size="xs" variant="ghost" disabled={input.checking} onClick={input.onCheck}>
          {input.checking ? "Checking…" : "Check again"}
        </Button>
      </>
    ),
  };
}

export function ThreadWorkspaceDialogHost() {
  const request = useAtomValue(threadWorkspaceDialogAtom);
  return request === null ? null : (
    <ThreadWorkspaceDialog
      key={`${scopedThreadKey(request.thread)}:${request.mode}`}
      request={request}
    />
  );
}

function ThreadWorkspaceDialog({ request }: { readonly request: ThreadWorkspaceDialogRequest }) {
  const { thread, mode } = request;
  const { environmentId } = thread;
  const shell = useThreadShell(thread);
  const current = useProject(shell ? scopeProjectRef(environmentId, shell.projectId) : null);
  const { scratchWorkspaceRootFor } = useScratchProject();
  const scratchRoot = scratchWorkspaceRootFor(environmentId);
  const currentIsScratch = current !== null && isScratchProject(current, scratchRoot);
  const projects = useProjects().filter(
    (project) =>
      project.environmentId === environmentId &&
      !project.archivedAt &&
      !isScratchProject(project, scratchRoot) &&
      (project.id !== shell?.projectId || shell.worktreePath !== null),
  );
  const move = useAtomCommand(projectEnvironment.moveThreadWorkspace, { reportFailure: false });
  const [selection, setSelection] = useState<ProjectId | "scratch" | null>(null);
  const [path, setPath] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const source = shell?.worktreePath ?? current?.workspaceRoot;
  const close = () => closeThreadWorkspaceDialog(request);
  const choosesFolder = mode === "directory" || mode === "project-directory";

  // The typed path is checked on the thread's server, which may not be this machine. Listing
  // the folder's own contents succeeds only when it exists and is a folder.
  const [checkedPath, pathCheck] = useDebouncedValue(path.trim(), { wait: 300 }, (state) => ({
    isPending: state.isPending,
  }));
  const folder = useEnvironmentQuery(
    choosesFolder && checkedPath !== ""
      ? filesystemEnvironment.browse({
          environmentId,
          input: {
            limit: 1,
            partialPath: /[\\/]$/.test(checkedPath) ? checkedPath : `${checkedPath}/`,
          },
        })
      : null,
  );
  const checking = pathCheck.state.isPending || folder.isPending || checkedPath !== path.trim();
  const pathIsFolder = choosesFolder && checkedPath !== "" && !checking && folder.isSuccess;
  const pathIsMissing = choosesFolder && checkedPath !== "" && !checking && folder.failure !== null;
  // The system folder picker only knows this machine's folders.
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const canBrowse =
    typeof window !== "undefined" &&
    window.desktopBridge !== undefined &&
    environmentId === primaryEnvironmentId;

  const target: ThreadWorkspaceDestination | null =
    mode === "scratch" || selection === "scratch"
      ? { type: "scratch" }
      : choosesFolder
        ? pathIsFolder
          ? { type: mode as "directory" | "project-directory", path: checkedPath }
          : null
        : selection === null
          ? null
          : { type: "project", projectId: selection };

  const submit = async (destination: ThreadWorkspaceDestination | null = target) => {
    if (!destination || pending) return;
    setPending(true);
    setError(null);
    const result = await move({
      environmentId,
      input: { threadId: thread.threadId, target: destination },
    });
    setPending(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: "Thread workspace updated" });
      close();
    } else if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(failure instanceof Error ? failure.message : "Could not change the workspace.");
    }
  };

  const browse = async () => {
    const picked = await readLocalApi()
      ?.dialogs.pickFolder()
      .catch(() => null);
    if (!picked) return;
    setPath(picked);
    await submit({ type: mode as "directory" | "project-directory", path: picked });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <DialogPopup showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>
            {mode === "scratch"
              ? "Continue without project"
              : mode === "project-directory"
                ? "Change project folder"
                : mode === "directory"
                  ? "Choose workspace folder"
                  : "Move thread to project"}
          </DialogTitle>
          <DialogDescription>
            {mode === "scratch"
              ? "This thread will continue in an empty folder. Its conversation stays here."
              : mode === "project-directory"
                ? "The project and its threads that use the project folder move to the new folder."
                : mode === "directory"
                  ? "This thread will run in the folder you choose. Its conversation stays here."
                  : "The conversation stays with the thread. Files stay in their current folder."}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id="thread-workspace-form"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
            className="space-y-4"
          >
            {mode === "project" && source ? (
              <div className="space-y-1 text-sm">
                <div className="font-medium">Current folder</div>
                <code className="block break-all text-xs text-muted-foreground">{source}</code>
              </div>
            ) : null}
            {mode === "project" ? (
              <RadioGroup
                aria-label="Destination project"
                value={selection ?? ""}
                onValueChange={(value) => setSelection(value as ProjectId | "scratch")}
                disabled={pending}
              >
                {projects.map((project) => (
                  <label
                    key={project.id}
                    className="flex cursor-pointer items-center gap-3 rounded-lg border border-border p-3"
                  >
                    <Radio value={project.id} />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium">{project.title}</span>
                      <span className="block break-all font-mono text-xs text-muted-foreground">
                        {project.workspaceRoot}
                      </span>
                    </span>
                  </label>
                ))}
                {!currentIsScratch && scratchRoot !== null ? (
                  <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-border p-3">
                    <Radio value="scratch" />
                    <span className="text-sm font-medium">No project</span>
                  </label>
                ) : null}
              </RadioGroup>
            ) : null}
            {choosesFolder ? (
              <div className="space-y-1.5">
                <div className="flex gap-1.5">
                  <Input
                    aria-label="Folder path"
                    placeholder="/absolute/path/on/the/thread's/machine"
                    value={path}
                    disabled={pending}
                    onChange={(event) => setPath(event.target.value)}
                  />
                  {canBrowse ? (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={pending}
                      onClick={() => void browse()}
                    >
                      Browse…
                    </Button>
                  ) : null}
                </div>
                {pathIsMissing ? (
                  <p className="text-xs text-destructive">There's no folder at this path.</p>
                ) : null}
              </div>
            ) : null}
            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
          </form>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={pending}>
            Cancel
          </Button>
          <Button type="submit" form="thread-workspace-form" disabled={pending || target === null}>
            {pending
              ? "Saving…"
              : mode === "scratch"
                ? "Continue"
                : choosesFolder
                  ? "Use this folder"
                  : "Move thread"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
