import {
  CommandId,
  type OrchestrationV2ThreadShell,
  ProjectId,
  type ThreadId,
  type ThreadWorkspaceDestination,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as EffectOutbox from "../orchestration-v2/EffectOutbox.ts";
import {
  OrchestratorDispatchError,
  threadHasUnfinishedWork,
} from "../orchestration-v2/Orchestrator.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import {
  planWorkspaceDetaches,
  type WorkspaceRepair,
} from "../orchestration-v2/WorkspaceSessions.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ManagedProjectFolders from "./ManagedProjectFolders.ts";
import * as ProjectService from "./ProjectService.ts";

export class ThreadWorkspaceError extends Schema.TaggedError<ThreadWorkspaceError>()(
  "ThreadWorkspaceError",
  {
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason;
  }
}

// The orchestrator's own string rejections are written for users; wrapped lower-level failures are not.
const isDispatchError = Schema.is(OrchestratorDispatchError);
const workspaceFailure = (fallback: string) => (cause: unknown) =>
  new ThreadWorkspaceError({
    reason: isDispatchError(cause) && typeof cause.cause === "string" ? cause.cause : fallback,
    cause,
  });

/** Where a thread can move: the destinations clients send, or a project's existing worktree. */
type MoveTarget =
  | ThreadWorkspaceDestination
  | {
      readonly type: "project-worktree";
      readonly projectId: ProjectId;
      /** The caller checks that this is one of the project's git worktrees. */
      readonly worktreePath: string;
      readonly branch?: string | undefined;
    };

export class ThreadWorkspaceService extends Context.Service<
  ThreadWorkspaceService,
  {
    /**
     * Points an idle thread at another project or one of its worktrees, a fresh No project folder, or a folder of its
     * own. For a thread whose project folder went missing, `project-directory` moves the
     * project itself to a new folder. The conversation stays; files stay where they were.
     */
    readonly moveWorkspace: (input: {
      readonly threadId: ThreadId;
      readonly target: MoveTarget;
    }) => Effect.Effect<
      { readonly projectId: ProjectId; readonly cwd: string },
      ThreadWorkspaceError
    >;
    /**
     * Turns a No project thread's folder into a project, in place, and moves every
     * thread working in that folder into it. Running it again finishes a partial move.
     */
    readonly promote: (input: {
      readonly threadId: ThreadId;
    }) => Effect.Effect<{ readonly projectId: ProjectId }, ThreadWorkspaceError>;
  }
>()("t3/project/ThreadWorkspaceService") {}

const make = Effect.gen(function* () {
  const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const effectOutbox = yield* EffectOutbox.EffectOutboxV2;
  const crypto = yield* Crypto.Crypto;
  const path = yield* Path.Path;
  const fileSystem = yield* FileSystem.FileSystem;

  const fail = (reason: string) => (cause: unknown) => new ThreadWorkspaceError({ reason, cause });

  const promote: ThreadWorkspaceService["Service"]["promote"] = Effect.fn(
    "ThreadWorkspaceService.promote",
  )(function* (input) {
    const thread = yield* threads.getThreadShell(input.threadId).pipe(
      Effect.mapError(fail("Could not read the thread.")),
      Effect.filterOrFail(
        (shell) => shell !== null,
        () => new ThreadWorkspaceError({ reason: "Thread not found." }),
      ),
    );
    const project = yield* projects
      .getById(thread.projectId)
      .pipe(Effect.mapError(fail("Could not read the thread's project.")));
    const folder = thread.worktreePath ?? Option.getOrUndefined(project)?.workspaceRoot;
    const scratchRoot = Option.getOrUndefined(yield* managedFolders.scratchRoot);
    const isScratch = yield* managedFolders.isScratchProject(thread.projectId);
    // A thread already rooted at its folder is a partial earlier promotion; finish it.
    const alreadyPromoted =
      Option.isSome(project) && project.value.workspaceRoot === folder && !isScratch;
    if (
      folder === undefined ||
      scratchRoot === undefined ||
      path.dirname(folder) !== scratchRoot ||
      !(isScratch || alreadyPromoted)
    ) {
      return yield* new ThreadWorkspaceError({
        reason: "Only a No project thread with its own folder can become a project.",
      });
    }

    const snapshot = yield* threads
      .getShellSnapshot()
      .pipe(Effect.mapError(fail("Could not read the threads in this folder.")));
    const moveSet = new Map<ThreadId, OrchestrationV2ThreadShell>();
    if (isScratch) moveSet.set(thread.id, thread);
    for (const candidate of [...snapshot.threads, ...snapshot.archivedThreads]) {
      if (candidate.worktreePath !== folder) continue;
      if (yield* managedFolders.isScratchProject(candidate.projectId)) {
        moveSet.set(candidate.id, candidate);
      }
    }

    for (const candidate of moveSet.values()) {
      const records = yield* threads
        .getThreadRecords(candidate.id, ["runs", "runtimeRequests"], { turnItemTypes: [] })
        .pipe(Effect.mapError(fail(`Could not read "${candidate.title}".`)));
      if (threadHasUnfinishedWork(records)) {
        return yield* new ThreadWorkspaceError({
          reason: `"${candidate.title}" is still working. Finish or stop it first.`,
        });
      }
    }

    return yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const projectId = yield* createProject(thread.title, folder);
        yield* scheduledTasks
          .moveThreadTasks({ threadIds: [...moveSet.keys()], projectId })
          .pipe(Effect.mapError(fail("Could not move the thread's scheduled tasks.")));
        for (const candidate of moveSet.values()) {
          const commandId = CommandId.make(`scratch-promotion:${yield* randomId}`);
          yield* threads
            .dispatch({
              type: "thread.project.adopt-folder",
              commandId,
              threadId: candidate.id,
              projectId,
            })
            .pipe(Effect.mapError(fail(`Could not move "${candidate.title}". Try again.`)));
        }
        return { projectId };
      }),
    );
  });

  const randomId = crypto.randomUUIDv4.pipe(
    Effect.mapError(fail("Could not create an id for the project.")),
  );

  // bootstrap returns the project that already owns the folder, so retries reuse it.
  const createProject = Effect.fn("ThreadWorkspaceService.createProject")(function* (
    title: string,
    workspaceRoot: string,
  ) {
    const id = yield* randomId;
    return yield* projects
      .bootstrap({
        commandId: CommandId.make(`scratch-promotion-project:${id}`),
        projectId: ProjectId.make(id),
        title,
        workspaceRoot,
      })
      .pipe(
        Effect.map(({ project }) => project.id),
        // bootstrap reads before locking; racing creates return the winner in a conflict.
        Effect.catchTags({
          ProjectConflictError: (conflict) => Effect.succeed(conflict.conflictingProjectId),
        }),
        Effect.mapError(fail("Could not create the project.")),
      );
  });

  /** Why a thread cannot change folders yet, or null. A finished run's capture still reads them. */
  const moveBlocker = Effect.fn("ThreadWorkspaceService.moveBlocker")(function* (
    threadId: ThreadId,
  ) {
    const records = yield* threads.getThreadRecords(threadId, ["runs", "runtimeRequests"], {
      turnItemTypes: [],
    });
    if (threadHasUnfinishedWork(records)) return "unfinished-work" as const;
    return (yield* effectOutbox.hasUnsettledCheckpointCapture(threadId))
      ? ("checkpoint-capture" as const)
      : null;
  });

  const moves = yield* KeyedLock.make<ThreadId>();
  const moveWorkspace: ThreadWorkspaceService["Service"]["moveWorkspace"] = Effect.fn(
    "ThreadWorkspaceService.moveWorkspace",
  )(
    function* ({ threadId, target }) {
      const thread = yield* threads
        .getThreadShell(threadId)
        .pipe(Effect.mapError(fail("Could not read the thread.")));
      if (thread === null || thread.deletedAt !== null || thread.archivedAt !== null) {
        return yield* new ThreadWorkspaceError({ reason: "Thread is unavailable." });
      }
      if (thread.lineage.relationshipToParent === "subagent") {
        return yield* new ThreadWorkspaceError({
          reason: "This thread cannot change workspace.",
        });
      }
      const blocker = yield* moveBlocker(threadId).pipe(
        Effect.mapError(fail("Could not read the thread's activity.")),
      );
      if (blocker !== null) {
        return yield* new ThreadWorkspaceError({
          reason:
            blocker === "unfinished-work"
              ? "Finish or stop the thread's current work before moving it."
              : "This thread is still saving a checkpoint. Try again after it finishes.",
        });
      }
      const projectId =
        target.type === "scratch"
          ? (yield* managedFolders.ensureScratchProject.pipe(
              Effect.mapError(fail("Could not open No project.")),
            )).projectId
          : target.type === "project" || target.type === "project-worktree"
            ? target.projectId
            : thread.projectId;
      const project = Option.getOrUndefined(
        yield* projects
          .getById(projectId)
          .pipe(Effect.mapError(fail("Could not read the project."))),
      );
      if (project === undefined || project.archivedAt != null) {
        return yield* new ThreadWorkspaceError({
          reason: "The destination project is unavailable.",
        });
      }
      const isScratch = yield* managedFolders.isScratchProject(projectId);
      const directoryTarget =
        target.type === "directory" || target.type === "project-directory"
          ? {
              type: target.type,
              path: expandHomePath(target.path, yield* HostProcess.HomeDirectory),
            }
          : null;
      if (directoryTarget !== null && !path.isAbsolute(directoryTarget.path)) {
        return yield* new ThreadWorkspaceError({
          reason: "Enter an absolute path on the thread's machine.",
        });
      }
      if (directoryTarget?.type === "project-directory") {
        if (isScratch || thread.worktreePath !== null) {
          return yield* new ThreadWorkspaceError({
            reason: "This thread does not use the project directory.",
          });
        }
        // Only a missing folder is repaired; one that came back keeps its project as it is.
        const root = project.workspaceRoot;
        const rootState = yield* fileSystem.stat(root).pipe(
          Effect.map((stat) => (stat.type === "Directory" ? "present" : "missing")),
          Effect.catch((error) =>
            Effect.succeed(error.reason._tag === "NotFound" ? "missing" : "unreadable"),
          ),
        );
        if (rootState !== "missing") {
          return yield* new ThreadWorkspaceError({
            reason:
              rootState === "present"
                ? "The project directory is available. Reopen the thread and try again."
                : `Could not check the project directory: ${root}`,
          });
        }
        // Every active thread in the project folder detaches its sessions during repair, so none
        // may be busy. A capture can still read the folder after its thread is archived.
        const rooted = yield* threads.getShellSnapshot({ projectId }).pipe(
          Effect.map(({ threads, archivedThreads }) =>
            [...threads, ...archivedThreads].filter(
              (candidate) =>
                candidate.projectId === projectId &&
                candidate.worktreePath === null &&
                candidate.lineage.relationshipToParent !== "subagent",
            ),
          ),
          Effect.mapError(fail("Could not read the project's threads.")),
        );
        if (
          !rooted.some((candidate) => candidate.id === threadId && candidate.archivedAt === null)
        ) {
          return yield* new ThreadWorkspaceError({
            reason: "The thread's workspace changed. Try again.",
          });
        }
        // Take the same locks as message dispatch, in a stable order across concurrent
        // repairs. Recheck the initiating thread too, once every lock is held.
        const repair = Effect.gen(function* () {
          const commandId = CommandId.make(`repair-project-directory:${yield* randomId}`);
          const now = yield* DateTime.now;
          const events: Array<WorkspaceRepair["events"][number]> = [];
          const effects: Array<WorkspaceRepair["effects"][number]> = [];
          for (const candidate of rooted) {
            const readError = fail(`Could not read "${candidate.title}".`);
            if (candidate.archivedAt === null) {
              const records = yield* threads
                .getThreadRecords(candidate.id, ["runs", "runtimeRequests", "providerSessions"], {
                  turnItemTypes: [],
                })
                .pipe(Effect.mapError(readError));
              if (threadHasUnfinishedWork(records)) {
                return yield* new ThreadWorkspaceError({
                  reason: `"${candidate.title}" is still working in this project. Finish or stop it first.`,
                });
              }
              const plan = yield* planWorkspaceDetaches({
                commandId,
                threadId: candidate.id,
                providerSessions: records.providerSessions,
                now,
                idAllocator,
              }).pipe(Effect.mapError(fail("Could not detach the project's sessions.")));
              events.push(...plan.events);
              effects.push(...plan.effects);
            }
            if (
              yield* effectOutbox
                .hasUnsettledCheckpointCapture(candidate.id)
                .pipe(Effect.mapError(readError))
            ) {
              return yield* new ThreadWorkspaceError({
                reason: `"${candidate.title}" is still saving a checkpoint. Try again after it finishes.`,
              });
            }
          }
          const repaired = yield* projects
            .update(
              {
                commandId,
                projectId,
                workspaceRoot: directoryTarget.path,
              },
              {
                expectedRoot: root,
                archivedByThread: new Map(
                  rooted.map((candidate) => [candidate.id, candidate.archivedAt !== null]),
                ),
                events,
                effects,
              },
            )
            .pipe(Effect.mapError(fail("Could not change the project folder. Try again.")));
          return { projectId, cwd: repaired.workspaceRoot };
        });
        return yield* rooted
          .map((candidate) => candidate.id)
          .sort()
          .reduceRight((effect, id) => threadCommands.withLock(id, effect), repair);
      }
      const worktreePath = yield* Effect.gen(function* () {
        if (directoryTarget?.type === "directory") {
          return yield* fileSystem
            .realPath(directoryTarget.path)
            .pipe(
              Effect.mapError(
                fail(`The destination directory is unavailable: ${directoryTarget.path}`),
              ),
            );
        }
        if (target.type === "project-worktree") return target.worktreePath;
        if (!isScratch) return null;
        // A No project thread keeps its own folder while it still exists.
        if (thread.projectId === projectId && thread.worktreePath !== null) {
          const worktreePath = thread.worktreePath;
          const exists = yield* fileSystem.stat(worktreePath).pipe(
            Effect.map((stat) => stat.type === "Directory"),
            Effect.catch((error) =>
              error.reason._tag === "NotFound"
                ? Effect.succeed(false)
                : Effect.fail(
                    new ThreadWorkspaceError({
                      reason: `Could not check the thread's folder: ${worktreePath}`,
                      cause: error,
                    }),
                  ),
            ),
          );
          if (exists) return worktreePath;
        }
        return yield* managedFolders
          .folderForThread({ threadId, projectId, text: thread.title })
          .pipe(
            Effect.mapError(fail("Could not create a No project folder.")),
            Effect.map(Option.getOrNull),
            Effect.filterOrFail(
              (folder) => folder !== null,
              () => new ThreadWorkspaceError({ reason: "Could not create a No project folder." }),
            ),
          );
      });
      const commandId = CommandId.make(`thread-workspace-move:${yield* randomId}`);
      yield* Effect.uninterruptible(
        Effect.gen(function* () {
          yield* threads
            .dispatch({
              type: "thread.workspace.move",
              commandId,
              threadId,
              projectId,
              worktreePath,
              ...(target.type === "project-worktree" && target.branch !== undefined
                ? { branch: target.branch }
                : {}),
              expectedProjectId: thread.projectId,
              expectedWorktreePath: thread.worktreePath,
            })
            .pipe(Effect.mapError(workspaceFailure("Could not change the thread's workspace.")));
          yield* scheduledTasks
            .moveThreadTasks({ threadIds: [threadId], projectId })
            .pipe(
              Effect.mapError(
                fail(
                  "The thread moved, but its scheduled tasks could not be updated. Retry the move.",
                ),
              ),
            );
        }),
      );
      return { projectId, cwd: worktreePath ?? project.workspaceRoot };
    },
    (effect, input) => moves.withLock(input.threadId, effect),
  );

  return ThreadWorkspaceService.of({ promote, moveWorkspace });
});

export const layer = Layer.effect(ThreadWorkspaceService, make).pipe(
  Layer.provide(ThreadCommandExecutor.layer),
  Layer.provide(IdAllocator.layer),
);
