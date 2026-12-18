import { Canvas, events, type ThreeEvent, useFrame, useThree } from "@react-three/fiber";
import { PlusIcon, SquareTerminalIcon } from "lucide-react";
import { scopedProjectKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { fileBasename } from "@t3tools/shared/path";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { isProviderNativeSubagentThread, type ScopedThreadRef } from "@t3tools/contracts";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  type Camera,
  CustomToneMapping,
  type Object3D,
  OrthographicCamera,
  Plane,
  Ray,
  Raycaster,
  Vector2,
  Vector3,
} from "three";
import { MapControls } from "three/examples/jsm/controls/MapControls.js";

import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useClientSettings } from "../../hooks/useSettings";
import { useThreadActions } from "../../hooks/useThreadActions";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { showContextMenuFallback } from "../../contextMenuFallback";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { formatElapsedDurationLabel } from "../../timestampFormat";
import { buildProjectGroups, selectProjectGroupingSettings } from "../../logicalProject";
import {
  readEnvironmentSupportsTitleRegeneration,
  readEnvironmentSupportsSubagentDetach,
  readThreadShell,
  useProjects,
  useServerConfigs,
  useThreadShells,
  useVisibleThreadShells,
  waitForThreadShell,
} from "../../state/entities";
import { useRightPanelStore } from "../../rightPanelStore";
import { useUiStateStore } from "../../uiStateStore";
import { toastManager } from "../ui/toast";
import type { Vec3, WorldDefinition } from "./definition/types";
import { validateWorldDefinition } from "./definition/validate";
import {
  arrangementColumns,
  EMPTY_ARCHIPELAGO_MEMORY,
  islandBounds,
  lookOf,
  resolveArchipelago,
  suggestHue,
  type WorldIsland,
  worktreeHat,
} from "./engine/archipelago";
import { EMPTY_BEAT_GATE, gateBeats } from "./engine/beats";
import {
  ageReplies,
  buildCharacterFacts,
  collapseSubagents,
  type CharacterFacts,
  isResting,
  islandIdleSeconds,
} from "./engine/facts";
import { islandObstacles } from "./engine/route";
import type { SlotRequest } from "./engine/slots";
import type { WorldCharacter } from "./engine/world";
import { type AbductedFigure, Abduction } from "./scene/Abduction";
import { BALLOON_NAME, BALLOON_PX, Character, HITBOX_NAME, WALK_PATH } from "./scene/Character";
import { geometry } from "./scene/geometries";
import { HAT_COUNT } from "./scene/Hat";
import {
  Island,
  LAGOON_REACH,
  MainlandCoast,
  WIDE_LAGOON_REACH,
  type FurnitureSpot,
} from "./scene/Island";
import { ISLAND_MOVE_MS, ISLAND_SINK_MS, IslandMotion } from "./scene/IslandMotion";
import { afterPaint, whenIdle } from "./scene/frames";
import { FadedContext, WorldDaylight } from "./scene/lighting";
import { palette } from "./scene/palette";
import { Manager } from "./scene/Manager";
import { WhaleSightings } from "./scene/Whales";
import { groundHeight, surfaceAt } from "./scene/terrain";
import { SIGN_TOP, Sign, signCorners, signTextColor } from "./scene/Sign";
import { ManagerBubble, type ManagerStatus } from "./ManagerBubble";
import { MissingFolderPill, useMissingProjects } from "./MissingFolderPill";
import { NewAgentBubble } from "./NewAgentBubble";
import { useNewAgentDraftStore } from "./newAgentDraftStore";
import { NewAgentProjectPicker } from "./NewAgentProjectPicker";
import { confirmArchive } from "./useArchiveShortcut";
import { useEnsureMainland } from "./useEnsureMainland";
import { useIslandSignStats } from "./useIslandSignStats";
import { useWorldHueStore } from "./worldHueStore";
import { islandPlate, islandStaleDays, useWorldIslandPrefsStore } from "./worldIslandPrefsStore";
import { useWorldLookStore, type WorldLook } from "./worldLookStore";
import { useWorldArrangementStore } from "./worldArrangementStore";
import { useWorldManagerStore, WORLD_MANAGERS_AVAILABLE } from "./worldManagerStore";
import { useWorldModeStore } from "./worldModeStore";
import { useWorldVisibilityStore } from "./worldVisibilityStore";
import { AddProjectButton, useAddProject } from "./AddProjectButton";
import { IslandsMenu } from "./IslandsMenu";

// The onboarding wizard module is heavy and only needed once the dialog opens.
const ImportHistoryDialog = lazy(() =>
  import("../onboarding/WelcomeWizard").then((module) => ({
    default: module.ImportHistoryDialog,
  })),
);
import { IslandBranchesPopover, type WorktreeSurfacesTarget } from "./IslandBranchesPopover";
import { IdleAlarmPopover } from "./IdleAlarmPopover";
import { IslandPullRequestDialog } from "./IslandPullRequestDialog";
import { IslandPullRequestsPopover } from "./IslandPullRequestsPopover";
import { SubagentsPopover } from "./SubagentsPopover";
import type { IslandPullRequestAgent, IslandPullRequestRow } from "./islandPullRequests";
import { useCreateIdleWorldThread } from "./useStartWorldAgent";
import { canOperateIsland } from "./islandAccess";
import { IslandPrefsDialog } from "./IslandPrefsDialog";
import { useProjectGroupUpdate } from "../../hooks/useProjectGroupUpdate";
import { useRemoveIsland } from "./useRemoveIsland";
import { IslandRunScriptDialog } from "./IslandRunScriptDialog";
import { RestoreArchivedDialog } from "./RestoreArchivedDialog";
import { layoutTags, type ScreenPoint } from "./scene/tagLayout";
import { type BubbleSide, placeBeside, placeOn, roomiestSide, type ScreenRect } from "./bubbleSide";
import { mainlandOffshore } from "./scene/coast";
import { isStoppable, WorldBubble } from "./WorldBubble";
import {
  BUBBLE_MOVED_ATTRIBUTE,
  BUBBLE_RESIZED_ATTRIBUTE,
  BubbleResizeFrame,
  CHAT_BUBBLE_SIZING,
} from "./BubbleResizeFrame";
import { VOICE_INPUT_ENABLED, voiceInputSupported } from "./useVoiceInput";

/**
 * The 3D world. Renders on demand only: a still scene draws no frames.
 * Walkers request frames until they arrive, and characters with an idle
 * animation share one throttled ticker that stops while the tab is hidden.
 */
export default function WorldCanvas(props: {
  /** The island at every size, smallest first; islands start at the smallest. */
  readonly definitions: ReadonlyArray<WorldDefinition>;
  readonly selectedKey: string | null;
  /** Opens a thread's full chat; settles once the chat shows it. */
  readonly onExpand: (ref: ScopedThreadRef) => Promise<void>;
  /**
   * The open chat's agent was archived: the chat moves to another agent in its worktree or
   * closes. Settles once it has.
   */
  readonly onChatArchived: (ref: ScopedThreadRef) => Promise<void>;
  /** Shows only the surfaces of a thread's worktree, its chat collapsed. */
  readonly onOpenSurfaces: (ref: ScopedThreadRef) => Promise<void>;
  /** Closes the chat and surfaces frame; a Cmd/Ctrl click on the map does this. */
  readonly onClosePanel: () => void;
  /** The open chat is hidden behind its worktree's surfaces; clicks then leave it hidden. */
  readonly chatCollapsed: boolean;
  /** The chat panel, if open; framing the islands keeps clear of it. */
  readonly panel: () => HTMLElement | null;
  /** The bars over the canvas's top and bottom edges; framing keeps clear of them too. */
  readonly bars: () => { readonly top: HTMLElement | null; readonly bottom: HTMLElement | null };
  /** The top bar spot where the project visibility menu goes. */
  readonly toolbar: HTMLElement | null;
  /**
   * A layer over the chat panel, matching the canvas's box, where the chat bubble goes so a
   * bubble too big for the space beside the panel covers it rather than slipping under it.
   */
  readonly overlay: HTMLElement | null;
}) {
  const {
    definitions,
    selectedKey,
    onExpand,
    onChatArchived,
    onOpenSurfaces,
    onClosePanel,
    chatCollapsed,
    panel,
    bars,
    toolbar,
    overlay,
  } = props;
  if (import.meta.env.DEV) definitions.forEach(assertValidDefinition);
  // Rules, pacing and the archipelago's settings are the same at every size.
  const definition = definitions[0]!;

  const threads = useVisibleThreadShells();
  const projects = useProjects();
  const serverConfigs = useServerConfigs();
  useEnsureMainland(projects);
  const localVisits = useUiStateStore((state) => state.threadLastVisitedAtById);
  const facts = useMemo(
    () => buildCharacterFacts({ threads, localLastVisitedAt: (key) => localVisits[key] }),
    [threads, localVisits],
  );
  // One island per sidebar project group, so clones of the same repository
  // share an island under the same name the sidebar shows.
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const {
    islandOf,
    mainland,
    projectOrder,
    projectTitles,
    projectRefs,
    projectRecords,
    projectMembers,
    projectCheckouts,
    projectArchived,
  } = useMemo(() => {
    const groups = buildProjectGroups({ projects, settings: groupingSettings });
    const islandOf = new Map<string, string>();
    for (const group of groups) {
      for (const ref of group.memberProjectRefs) islandOf.set(scopedProjectKey(ref), group.key);
    }
    // Threads without a project live on the mainland, land left of every island.
    const mainland = new Set(
      groups
        .filter((group) =>
          group.members.some(({ project }) =>
            isScratchProject(
              project,
              serverConfigs.get(project.environmentId)?.scratchWorkspaceRoot,
            ),
          ),
        )
        .map((group) => group.key),
    );
    // Signs are read at a glance: "owner/repo" groups show just the repo.
    const title = (group: (typeof groups)[number]) =>
      mainland.has(group.key) ? "Mainland" : fileBasename(group.label);
    // The mainland leads every list, then islands line up by the name on their sign.
    const sorted = groups.toSorted(
      (a, b) =>
        Number(mainland.has(b.key)) - Number(mainland.has(a.key)) ||
        title(a).localeCompare(title(b), undefined, { sensitivity: "base", numeric: true }) ||
        a.key.localeCompare(b.key),
    );
    return {
      islandOf,
      mainland,
      projectOrder: sorted.map((group) => group.key),
      projectTitles: new Map(sorted.map((group) => [group.key, title(group)])),
      // New agents on an island start in its group's main project.
      projectRefs: new Map(
        sorted.map((group) => [
          group.key,
          {
            environmentId: group.representative.environmentId,
            projectId: group.representative.id,
          },
        ]),
      ),
      // Signs show the main project's icon, as the sidebar does for the group.
      projectRecords: new Map(sorted.map((group) => [group.key, group.representative])),
      projectMembers: new Map(sorted.map((group) => [group.key, group.memberProjectRefs])),
      // Archived islands leave pickers; the map keeps its order.
      projectArchived: new Map(sorted.map((group) => [group.key, group.archived])),
      // An icon is the group's, so changing it from the sign changes it on every checkout.
      projectCheckouts: new Map(
        sorted.map((group) => [
          group.key,
          [
            group.representative,
            ...group.members
              .map((member) => member.project)
              .filter((project) => project !== group.representative),
          ],
        ]),
      ),
    };
  }, [projects, groupingSettings, serverConfigs]);
  const islandFacts = useMemo(
    () => facts.map((f) => ({ ...f, projectKey: islandOf.get(f.projectKey) ?? f.projectKey })),
    [facts, islandOf],
  );
  // One smaller figure per agent stands for all of its subagents.
  const collapsed = useMemo(() => collapseSubagents(islandFacts), [islandFacts]);
  // Archived characters leave by saucer: the real one is hidden at once and
  // a stand-in of it is beamed up from where it stood. New agents started here
  // arrive the same way, hidden until their stand-in has landed on their pile.
  const [abductions, setAbductions] = useState<
    ReadonlyArray<{
      readonly id: number;
      readonly islandKeys: ReadonlyArray<string>;
      readonly figures: ReadonlyArray<AbductedFigure>;
      /** The archived agents' facts, keeping their places until the saucer has gone. */
      readonly held?: ReadonlyArray<CharacterFacts>;
      /** Where on its island the new agent lands, so it walks on from there to its spot. */
      readonly arriving?: { readonly landed: boolean; readonly at: Vec3 };
    }>
  >([]);
  const abductionId = useRef(0);
  // Agents being archived hold their places from the moment it is asked, so
  // the island does not shrink while the server answers and the saucer comes.
  const [archiving, setArchiving] = useState<ReadonlyArray<CharacterFacts>>([]);
  // Islands hidden from the projects menu leave the map; the rest close up.
  const hideIsland = useWorldVisibilityStore((state) => state.toggleHidden);
  const showOnlyIsland = useWorldVisibilityStore((state) => state.showOnly);
  const openIslandsMenuAt = useWorldVisibilityStore((state) => state.openMenuAt);
  // What the layout has caught up to: islands being hidden sink first and only then
  // leave it, so the rest close up after; islands being shown join it at once, and rise
  // once the rest have moved aside.
  const [layout, setLayout] = useState(() => ({
    hidden: useWorldVisibilityStore.getState().hidden,
    // Islands just shown, which wait for the rest to move aside before growing in.
    appearing: NO_KEYS,
    leaving: NO_KEYS,
  }));
  const laidOut = layout.hidden;
  // Told by each island when it has finished sinking (or rising back).
  const onIslandSunk = useRef<(key: string, sunk: boolean) => void>(() => {});
  useEffect(() => {
    let caughtUp = useWorldVisibilityStore.getState().hidden;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Islands all the way under the water, and the hide waiting on them.
    const sunk = new Set<string>();
    let waiting: { readonly leaving: ReadonlyArray<string>; readonly commit: () => void } | null =
      null;
    const commitOnceSunk = () => {
      if (waiting?.leaving.every((key) => sunk.has(key))) waiting.commit();
    };
    onIslandSunk.current = (key, isSunk) => {
      if (isSunk) sunk.add(key);
      else sunk.delete(key);
      commitOnceSunk();
    };
    const unsubscribe = useWorldVisibilityStore.subscribe(({ hidden }, previous) => {
      if (hidden === previous.hidden) return;
      clearTimeout(timer);
      waiting = null;
      const leaving = Object.keys(hidden).filter((key) => !caughtUp[key]);
      const commit = () => {
        clearTimeout(timer);
        waiting = null;
        // They leave the map, so a later show starts them under the water afresh.
        for (const key of leaving) sunk.delete(key);
        const appearing = new Set(Object.keys(caughtUp).filter((key) => !hidden[key]));
        caughtUp = hidden;
        setLayout({ hidden, appearing, leaving: NO_KEYS });
      };
      if (leaving.length === 0 || reducedMotion()) return commit();
      setLayout((current) => ({ ...current, leaving: new Set(leaving) }));
      waiting = { leaving, commit };
      // In case an island never reports back, as in a tab that draws no frames.
      timer = setTimeout(commit, ISLAND_SINK_MS * 3);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
      onIslandSunk.current = () => {};
    };
  }, []);
  const visibleOrder = useMemo(
    () => projectOrder.filter((key) => !laidOut[key]),
    [projectOrder, laidOut],
  );
  const visibleFacts = useMemo(() => {
    // Archived agents still hold their spots while archiving and under the beam,
    // so the beach only closes ranks once the saucer has flown off with them.
    const live = new Set(collapsed.facts.map((f) => f.key));
    const held = [...archiving, ...abductions.flatMap((a) => a.held ?? [])].filter(
      (f) => !live.has(f.key),
    );
    return [...collapsed.facts, ...held].filter((f) => !laidOut[f.projectKey]);
  }, [collapsed, archiving, abductions, laidOut]);
  // The mainland has no repository, so its sign has no branches or pull requests to count.
  const visibleMembers = useMemo(
    () =>
      new Map(
        visibleOrder
          .filter((key) => !mainland.has(key))
          .map((key) => [key, projectMembers.get(key) ?? []]),
      ),
    [visibleOrder, projectMembers, mainland],
  );
  const islandPrefs = useWorldIslandPrefsStore((state) => state.prefs);
  const signStats = useIslandSignStats(visibleMembers, projects);
  const missingProjects = useMissingProjects(projects);
  const arrangement = useWorldArrangementStore((state) => state.arrangement);
  // Islands of projects just added, from any device or agent, ripple a moment while the
  // map zooms out to show them. Each batch is a new layout; the ripple stops FRESH_RIPPLE_MS
  // after the latest.
  const [freshIslands, setFreshIslands] = useState({ keys: NO_KEYS, batch: 0 });
  const seenIslands = useRef<ReadonlySet<string>>(new Set(projectOrder));
  useEffect(() => {
    const seen = seenIslands.current;
    seenIslands.current = new Set(projectOrder);
    // Islands showing up as an environment connects are not new; only recently created ones are.
    const now = Date.now();
    const added = projectOrder.filter(
      (key) =>
        !seen.has(key) &&
        !mainland.has(key) &&
        (projectCheckouts.get(key) ?? []).some(
          (project) => now - Date.parse(project.createdAt) < FRESH_PROJECT_MS,
        ),
    );
    if (added.length === 0) return;
    setFreshIslands((current) => ({
      keys: new Set([...current.keys, ...added]),
      batch: current.batch + 1,
    }));
  }, [projectOrder, projectCheckouts, mainland]);
  useEffect(() => {
    if (freshIslands.batch === 0) return;
    const timer = setTimeout(
      () => setFreshIslands((current) => ({ ...current, keys: NO_KEYS })),
      FRESH_RIPPLE_MS,
    );
    return () => clearTimeout(timer);
  }, [freshIslands.batch]);
  // Islands where an agent just finished its turn and went to rest ripple for
  // FINISH_RIPPLE_MS, by island key, with the stamp of the latest finish there.
  const rippleOnFinish = useClientSettings((settings) => settings.worldRippleOnAgentFinish);
  const [finishedIslands, setFinishedIslands] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const wasResting = useRef<ReadonlyMap<string, boolean> | null>(null);
  const finishTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const previous = wasResting.current;
    wasResting.current = new Map(visibleFacts.map((f) => [f.key, isResting(f)]));
    // Agents seen for the first time, e.g. as an environment connects, did not just finish.
    if (previous === null || !rippleOnFinish) return;
    const done = new Set(
      visibleFacts
        .filter((f) => !f.kid && isResting(f) && previous.get(f.key) === false)
        .map((f) => f.projectKey),
    );
    if (done.size === 0) return;
    const stamp = performance.now();
    setFinishedIslands((current) => {
      const next = new Map(current);
      for (const key of done) next.set(key, stamp);
      return next;
    });
    const timer = setTimeout(() => {
      finishTimers.current.delete(timer);
      setFinishedIslands((current) => {
        const next = new Map([...current].filter(([key, at]) => !done.has(key) || at !== stamp));
        return next.size === current.size ? current : next;
      });
    }, FINISH_RIPPLE_MS);
    finishTimers.current.add(timer);
  }, [visibleFacts, rippleOnFinish]);
  useEffect(() => {
    const timers = finishTimers.current;
    return () => timers.forEach(clearTimeout);
  }, []);
  // A new one makes the camera frame every island where they settle.
  // Rising islands come last, once the rest have moved aside.
  const islandLayout = useMemo(
    () => ({
      arrangement,
      laidOut,
      added: freshIslands.batch,
      settleMs: reducedMotion()
        ? 0
        : ISLAND_MOVE_MS + (layout.appearing.size > 0 ? ISLAND_SINK_MS : 0),
    }),
    [arrangement, laidOut, freshIslands.batch, layout.appearing],
  );
  const [memory] = useState(createArchipelagoMemory);
  // Piles picked for agents started from them, by the thread they will become.
  const [requested, setRequested] = useState<ReadonlyMap<string, SlotRequest>>(new Map());
  const chosenHues = useWorldHueStore((state) => state.chosen);
  const chooseHue = useWorldHueStore((state) => state.choose);
  // Re-check while anyone works, so a thread that goes quiet is noticed, and
  // more slowly while anyone rests, so resters change pose as their reply ages.
  const anyoneWorking = facts.some((f) => f.status === "working");
  const anyoneResting = facts.some(isResting);
  // An idle alarm also needs the time, to notice when an island has sat idle long enough.
  const anyIdleAlarm = Object.values(islandPrefs).some(
    (prefs) => prefs.idleAlarmMinutes !== undefined,
  );
  const clock = useClock(
    anyoneWorking ? QUIET_CHECK_MS : anyoneResting || anyIdleAlarm ? REST_CHECK_MS : null,
  );
  // Where each walker's see-through copy stands, by character, in its island's frame.
  // Resters hold their line while one stands on a spot there.
  const [ghosts, setGhosts] = useState<ReadonlyMap<string, Vec3>>(() => new Map());
  const registerGhost = useCallback((key: string, at: Vec3 | null) => {
    setGhosts((all) => {
      if (at === null ? !all.has(key) : all.get(key) === at) return all;
      const next = new Map(all);
      if (at === null) next.delete(key);
      else next.set(key, at);
      return next;
    });
  }, []);
  const islands = useMemo(
    () =>
      memory.resolve({
        facts: visibleFacts,
        definition,
        sizes: definitions,
        projectOrder: visibleOrder,
        hueCount: palette.families.length,
        hatCount: HAT_COUNT,
        chosenHues,
        checkedAt: clock,
        requested,
        ghosts,
        columns: arrangementColumns(
          arrangement,
          visibleOrder.filter((key) => !mainland.has(key)).length,
        ),
        mainland,
      }),
    [
      memory,
      visibleFacts,
      definition,
      definitions,
      visibleOrder,
      clock,
      requested,
      ghosts,
      chosenHues,
      arrangement,
      mainland,
    ],
  );
  // The open chat's header shows its character, so it needs the same look.
  const setLooks = useWorldLookStore((state) => state.setLooks);
  const recolorFamily = useCallback(
    (
      island: { readonly hues: ReadonlyMap<string, number> } | undefined,
      seed: string,
      hue: number,
    ) =>
      // A family already wearing it on this island steps aside to a free colour.
      chooseHue(
        seed,
        hue,
        [...(island?.hues ?? [])].flatMap(([other, worn]) => (worn === hue ? [other] : [])),
      ),
    [chooseHue],
  );
  useEffect(() => {
    const looks = new Map<string, WorldLook>();
    // The chat header's colour picker finds its character's family by thread key.
    const families = new Map<string, { readonly island: WorldIsland; readonly seed: string }>();
    for (const island of islands) {
      const plate = signPlate(islandPlate(island.key, islandPrefs[island.key]));
      for (const { facts: character } of island.characters) {
        families.set(character.key, { island, seed: character.lookSeed });
        looks.set(character.key, { ...lookOf(island, character), kid: character.kid, plate });
      }
    }
    setLooks(looks, (threadKey, hue) => {
      const family = families.get(threadKey);
      if (family !== undefined) recolorFamily(family.island, family.seed, hue);
    });
  }, [islands, islandPrefs, setLooks, recolorFamily]);
  useEffect(() => () => setLooks(new Map(), null), [setLooks]);
  // Overlays above a hat sit higher, so the hat stays in view.
  const hatted = useMemo(
    () =>
      new Set(
        islands.flatMap((island) =>
          island.characters.flatMap(({ facts: character }) =>
            lookOf(island, character).hat === null ? [] : [character.key],
          ),
        ),
      ),
    [islands],
  );
  const islandSpots = useMemo(
    () =>
      islands.map(({ key, offset, definition: sized }) => {
        const island = islandBounds(sized);
        const coast = mainland.has(key) ? mainlandOffshore(sized) : null;
        return {
          key,
          x: offset[0] + (island.minX + island.maxX) / 2,
          z: offset[2] + (island.minZ + island.maxZ) / 2,
          shoreRadius: Math.max(island.maxX - island.minX, island.maxZ - island.minZ) / 2,
          offshore:
            coast === null
              ? undefined
              : (x: number, z: number) => coast(x - offset[0], z - offset[2]),
        };
      }),
    [islands, mainland],
  );
  // When each snoozed island's idle alarm may go off again, by island key.
  const [idleSnoozedUntil, setIdleSnoozedUntil] = useState<Readonly<Record<string, number>>>({});
  // A dismissed island's latest reply when it was dismissed: its alarm stays quiet until a newer one.
  const [idleDismissedAt, setIdleDismissedAt] = useState<Readonly<Record<string, number>>>({});
  // Islands idle for longer than their alarm allows, which ripple for you in wavy rings.
  const idleAlarmed = useMemo(
    () =>
      new Set(
        islands.flatMap((island) => {
          const minutes = islandPrefs[island.key]?.idleAlarmMinutes;
          if (minutes === undefined) return [];
          const facts = island.characters.map((c) => c.facts);
          const idle = islandIdleSeconds(facts);
          if (idle === null) return [];
          if (idle < minutes * 60 || clock < (idleSnoozedUntil[island.key] ?? 0)) return [];
          if (idleDismissedAt[island.key] === latestReplyMs(facts)) return [];
          return [island.key];
        }),
      ),
    [islands, islandPrefs, idleSnoozedUntil, idleDismissedAt, clock],
  );
  const ambientFps = Math.max(
    0,
    ...islands.flatMap((island) => island.characters.map((c) => c.activity.ambientFps ?? 0)),
    islands.some(
      (island) =>
        island.ripple ||
        idleAlarmed.has(island.key) ||
        freshIslands.keys.has(island.key) ||
        finishedIslands.has(island.key),
    )
      ? definition.archipelago.ripple.fps
      : 0,
  );

  // The reply bubble belongs to one character at a time; clicking it again,
  // or empty ground, closes it.
  const [bubbleKey, setBubbleKey] = useState<string | null>(null);
  const bubble =
    bubbleKey === null
      ? null
      : (islands.flatMap((island) => island.characters).find((c) => c.facts.key === bubbleKey) ??
        null);
  const bubbleIsland =
    bubble === null ? undefined : islands.find((island) => island.key === bubble.facts.projectKey);
  // Characters cmd-clicked together, e.g. to archive them in one go.
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  // The bubble opened by "Send voice command" starts listening right away.
  const [listenKey, setListenKey] = useState<string | null>(null);
  // The figure standing for several subagents lists them, at the point it was clicked.
  const [subagentsOn, setSubagentsOn] = useState<{
    readonly parentKey: string;
    readonly point: { readonly x: number; readonly y: number };
  } | null>(null);
  const selectCharacter = (character: WorldCharacter, point: { x: number; y: number }) => {
    const { key } = character.facts;
    setPicked(new Set());
    setListenKey(null);
    if (character.facts.subagentCount > 1 && character.facts.parentKey !== null) {
      setBubbleKey(null);
      setNewAgent(null);
      closeManager();
      setSubagentsOn({ parentKey: character.facts.parentKey, point });
      return;
    }
    // With a chat shown, a click switches the chat to that character instead. A collapsed
    // chat stays collapsed: the click opens the bubble, whose expand button shows the chat.
    if (selectedKey !== null && !chatCollapsed) {
      setBubbleKey(null);
      switchChat(character.facts);
      return;
    }
    // Opening a character's bubble closes a new-agent bubble, which keeps its task as a draft.
    // Clicking it again leaves the bubble open.
    if (bubbleKey !== key) setNewAgent(null);
    closeManager();
    setBubbleKey(key);
  };
  // One island's manager popover at a time. Closed while he is thinking or
  // waiting on an answer, it stays mounted but hidden, so the question waits
  // and his balloon shows; clicking him brings it back.
  const [manager, setManager] = useState<{
    readonly islandKey: string;
    readonly open: boolean;
  } | null>(null);
  const [managerStatus, setManagerStatus] = useState<ManagerStatus>("idle");
  // The top bar's megaphone toggle hides every manager, and drops a talk in progress.
  const managersOn = useWorldManagerStore((state) => WORLD_MANAGERS_AVAILABLE && state.enabled);
  useEffect(() => {
    if (managersOn) return;
    setManager(null);
    setCalling(null);
  }, [managersOn]);
  // Who he is calling a message over to, for a few seconds after you send it.
  const [calling, setCalling] = useState<{
    readonly islandKey: string;
    readonly agentKey: string | null;
  } | null>(null);
  useEffect(() => {
    if (calling === null) return;
    const id = setTimeout(() => setCalling(null), MANAGER_CALL_MS);
    return () => clearTimeout(id);
  }, [calling]);
  const closeManager = () =>
    setManager((current) =>
      current === null || managerStatus === "idle" ? null : { ...current, open: false },
    );
  const toggleManager = (islandKey: string) => {
    setBubbleKey(null);
    setPicked(new Set());
    setNewAgent(null);
    if (manager?.islandKey === islandKey && manager.open) closeManager();
    else setManager({ islandKey, open: true });
  };
  const managerKeys = useMemo(
    () => (manager?.open === true ? [`manager:${manager.islandKey}`] : []),
    [manager],
  );
  const togglePicked = (character: WorldCharacter) => {
    // The character already singled out (its bubble or open chat) starts the selection.
    const anchor = bubble?.facts.key ?? ringKey;
    const anchorShown = islands.some((island) =>
      island.characters.some((c) => c.facts.key === anchor),
    );
    setBubbleKey(null);
    setPicked((current) => {
      const next = new Set(current);
      if (next.size === 0 && anchor !== null && anchorShown) next.add(anchor);
      if (!next.delete(character.facts.key)) next.add(character.facts.key);
      return next;
    });
  };
  const openChat = (character: WorldCharacter) => openThreadChat(character.facts);
  const openThreadChat = (thread: { readonly key: string; readonly ref: ScopedThreadRef }) => {
    setBubbleKey(null);
    useWorldModeStore.getState().focusChatOf(thread.key);
    switchChat(thread);
  };
  // The ring moves to the clicked character (and its bubble closes) at once;
  // the chat, heavier to mount or swap, follows once that has been drawn.
  // Clicking on before it does drops the chat still waiting.
  const [switchingTo, setSwitchingTo] = useState<string | null>(null);
  const pendingChat = useRef<(() => void) | null>(null);
  const dropPendingChat = useCallback(() => {
    pendingChat.current?.();
    pendingChat.current = null;
  }, []);
  const switchChat = ({ key, ref }: { readonly key: string; readonly ref: ScopedThreadRef }) => {
    dropPendingChat();
    if (key === selectedKey) {
      setSwitchingTo(null);
      // The chat may be collapsed to its surfaces; picking its agent shows it again.
      void onExpand(ref);
      return;
    }
    setSwitchingTo(key);
    pendingChat.current = afterPaint(() => {
      pendingChat.current = null;
      void onExpand(ref).finally(() =>
        setSwitchingTo((current) => (current === key ? null : current)),
      );
    });
  };
  useEffect(() => dropPendingChat, [dropPendingChat]);
  const chatKey = switchingTo ?? selectedKey;
  // A chat collapsed to its worktree's surfaces singles out no agent: nobody wears the ring
  // and the map does not fly to its thread.
  const shownChatKey = chatCollapsed ? null : selectedKey;
  const ringKey = switchingTo ?? shownChatKey;
  const roots = useRef(new Map<string, Object3D>());
  const registerRoot = useCallback((key: string, root: Object3D | null) => {
    if (root === null) roots.current.delete(key);
    else roots.current.set(key, root);
  }, []);
  // Each island's sign, so framing an island keeps its whole board in view.
  const signs = useRef(new Map<string, Object3D>());
  const bubbleRef = useRef<HTMLDivElement>(null);

  /** One saucer takes everyone archived together. */
  const abduct = (characters: ReadonlyArray<WorldCharacter>) => {
    const islandKeys = new Set<string>();
    // Their feet and heads, so the map can make sure they are seen leaving.
    const seen: Vector3[] = [];
    const figures = characters.flatMap((character): AbductedFigure[] => {
      const root = roots.current.get(character.facts.key);
      if (root === undefined) return [];
      const at = root.getWorldPosition(new Vector3());
      seen.push(at, at.clone().setY(at.y + FOLLOW_HEIGHT * root.scale.y));
      const island = islands.find((i) => i.characters.includes(character));
      if (island !== undefined) islandKeys.add(island.key);
      const look = lookOf(island, character.facts);
      return [
        {
          key: character.facts.key,
          position: [at.x, at.y, at.z],
          scale: root.scale.y,
          facing: root.rotation.y,
          shades: palette.families[look.hue]!,
          hat: look.hat,
        },
      ];
    });
    if (figures.length === 0) return;
    abductionId.current += 1;
    setAbductions((all) => [
      ...all,
      {
        id: abductionId.current,
        islandKeys: [...islandKeys],
        figures,
        held: characters.map((character) => character.facts),
      },
    ]);
    keepInView.current?.(seen);
  };
  /** The saucer brings a new agent down onto its pile. */
  const arrive = (
    island: WorldIsland,
    slotIndex: number,
    thread: { readonly key: string; readonly hue: number; readonly worktreePath: string | null },
  ) => {
    const area = island.definition.areas[definition.archipelago.newAgents.area];
    const slot = area?.kind === "fixed" ? area.slots[slotIndex] : undefined;
    if (slot === undefined) return;
    const [x, y, z] = slot.position;
    abductionId.current += 1;
    setAbductions((all) => [
      ...all,
      {
        id: abductionId.current,
        islandKeys: [island.key],
        figures: [
          {
            key: thread.key,
            position: [
              island.offset[0] + x,
              island.offset[1] + y + groundHeight(island.definition)(x, z),
              island.offset[2] + z,
            ],
            scale: definition.movement.characterScale,
            facing: slot.facing,
            shades: palette.families[thread.hue]!,
            // A new worktree's hat is not decided until it lands; an existing one's already is.
            hat: worktreeHat(island, thread.worktreePath),
          },
        ],
        arriving: { landed: false, at: slot.position },
      },
    ]);
  };
  const abducted = new Set(
    abductions.flatMap((a) =>
      a.arriving?.landed === true ? [] : a.figures.map((figure) => figure.key),
    ),
  );
  const landedAt = new Map(
    abductions.flatMap((a) =>
      a.arriving?.landed === true
        ? a.figures.map((figure): [string, Vec3] => [figure.key, a.arriving!.at])
        : [],
    ),
  );
  // An island keeps its colour while a saucer is over it, taking or bringing agents.
  const leaving = new Set(abductions.flatMap((a) => a.islandKeys));

  const holdViewOnClose = useRef<(() => void) | null>(null);
  const keepInView = useRef<((points: ReadonlyArray<Vector3>) => void) | null>(null);
  const showBeside = useRef<ShowBeside | null>(null);
  const makeRoom = useRef<MakeRoom | null>(null);
  const { archiveThread } = useThreadActions();
  // Archive, not delete: each can be undone from its toast or Settings → Archived.
  const archiveAll = async (
    chosen: ReadonlyArray<WorldCharacter>,
    /** Subagents the world draws as one figure. They leave with it, without a figure of their own. */
    chosenExtras: ReadonlyArray<CharacterFacts> = [],
  ) => {
    setPicked(new Set());
    setBubbleKey(null);
    // An agent's idle subagents leave with it: the server archives them along with it.
    // A busy one stays, and so does the figure standing for it.
    const members = chosen.map((character) =>
      character.facts.kid ? [] : (collapsed.subagentsOf.get(character.facts.key) ?? []),
    );
    const family = members.flatMap((kids) => kids.filter(isResting));
    const figureKeys = new Set(
      members.flatMap((kids) => (kids.every(isResting) ? kids.map((kid) => kid.key) : [])),
    );
    const figures = islands
      .flatMap((island) => island.characters)
      .filter((character) => figureKeys.has(character.facts.key));
    const characters = [
      ...new Map(
        [...chosen, ...figures].map((character) => [character.facts.key, character]),
      ).values(),
    ];
    const facts = [
      ...new Map(
        [...characters.map((character) => character.facts), ...chosenExtras, ...family].map(
          (fact) => [fact.key, fact],
        ),
      ).values(),
    ];
    const keys = new Set(facts.map((fact) => fact.key));
    // An idle one leaves with the furthest ancestor leaving too, which archives the ones
    // under it; a busy one picked by hand is archived itself, since the server leaves it.
    const parentOf = new Map(islandFacts.map((fact) => [fact.key, fact.parentKey]));
    const leadOf = (fact: CharacterFacts) => {
      let lead = fact.key;
      if (!isResting(fact)) return lead;
      let key: string | null | undefined = parentOf.get(fact.key) ?? fact.parentKey;
      for (let depth = 0; key != null && depth < 32; depth += 1) {
        if (keys.has(key)) lead = key;
        key = parentOf.get(key);
      }
      return lead;
    };
    // The open chat leaves its agent when it is archived, maybe before the archive call
    // returns; the map stays where it is rather than going back to its view before the chat.
    if (selectedKey !== null && keys.has(selectedKey)) holdViewOnClose.current?.();
    // Only the drawn characters keep their spots. The hidden subagents were never placed.
    setArchiving((all) => [...all, ...characters.map((character) => character.facts)]);
    const results = await Promise.all(
      facts
        .filter((fact) => leadOf(fact) === fact.key)
        .map(async (fact) => ({
          fact,
          result: await archiveThread(fact.ref),
        })),
    );
    const succeeded = new Set(
      results.flatMap(({ fact, result }) => (result._tag === "Success" ? [fact.key] : [])),
    );
    const archivedKeys = new Set(
      facts.flatMap((fact) => (succeeded.has(leadOf(fact)) ? [fact.key] : [])),
    );
    const archived = characters.filter((character) => archivedKeys.has(character.facts.key));
    try {
      // The open chat leaves an archived agent first, so its saucer is seen leaving.
      const chatFact = facts.find((fact) => fact.key === selectedKey && archivedKeys.has(fact.key));
      if (chatFact !== undefined) await onChatArchived(chatFact.ref);
      abduct(archived);
    } finally {
      setArchiving((all) => all.filter((f) => !keys.has(f.key)));
    }
    const failed = results.flatMap(({ fact, result }) =>
      result._tag === "Failure" ? [{ fact, error: squashAtomCommandFailure(result) }] : [],
    );
    const first = failed[0];
    if (first !== undefined) {
      toastManager.add({
        type: "error",
        title:
          failed.length === 1
            ? `Could not archive "${first.fact.title || "Untitled thread"}"`
            : `Could not archive ${failed.length} agents`,
        description:
          first.error instanceof Error && first.error.message !== ""
            ? first.error.message
            : "Try again.",
      });
    }
  };

  const [zoomTo, setZoomTo] = useState<{ readonly key: string } | null>(null);
  // The chat frame's project chip asks for its agent's island.
  const islandFocusRequest = useWorldModeStore((state) => state.islandFocusRequest);
  const focusIsland = useEffectEvent((threadKey: string) => {
    const island = islands.find((entry) =>
      entry.characters.some((character) => character.facts.key === threadKey),
    );
    if (island !== undefined) setZoomTo({ key: island.key });
  });
  useEffect(() => {
    if (islandFocusRequest !== null) focusIsland(islandFocusRequest.threadKey);
  }, [islandFocusRequest]);
  const [restoringOn, setRestoringOn] = useState<string | null>(null);
  const [listOn, setListOn] = useState<{
    readonly key: string;
    readonly point: { readonly x: number; readonly y: number };
  } | null>(null);
  const [pullRequestsOn, setPullRequestsOn] = useState<{
    readonly key: string;
    readonly point: { readonly x: number; readonly y: number };
  } | null>(null);
  // A PR no agent on its island works on, whose details show in a dialog.
  const [pullRequestShown, setPullRequestShown] = useState<IslandPullRequestRow | null>(null);
  // The agents on the island whose PRs are listed, its subagents aside.
  const pullRequestAgents = useMemo((): ReadonlyArray<IslandPullRequestAgent> => {
    if (pullRequestsOn === null) return [];
    const keys = new Set(
      islands
        .find((island) => island.key === pullRequestsOn.key)
        ?.characters.flatMap(({ facts }) => (facts.kid ? [] : [facts.key])),
    );
    return threads.filter((thread) =>
      keys.has(scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id })),
    );
  }, [pullRequestsOn, islands, threads]);
  // An agent's PR opens beside its chat; one nobody works on opens on its own.
  const openIslandPullRequest = (row: IslandPullRequestRow) => {
    if (row.agent === null) return setPullRequestShown(row);
    const ref = { environmentId: row.agent.environmentId, threadId: row.agent.id };
    useRightPanelStore.getState().openPullRequest(ref, {
      projectId: row.projectId,
      host: row.host,
      repository: row.repository,
      number: row.number,
      url: row.url,
    });
    openThreadChat({ key: scopedThreadKey(ref), ref });
  };
  // The island whose preferences are open.
  const [prefsOn, setPrefsOn] = useState<string | null>(null);
  const removeIsland = useRemoveIsland();
  const { updateProjectGroup, canOrganizeProjectGroup } = useProjectGroupUpdate();
  const hiddenIslands = useWorldVisibilityStore((state) => state.hidden);
  // Archiving also takes the island off this map, and unarchiving puts it back, so the map and
  // the project lists agree. The island's hidden state is the viewer's own and may already match.
  const archiveIsland = async (key: string, archived: boolean) => {
    const result = await updateProjectGroup(
      projectCheckouts.get(key) ?? [],
      { archived },
      archived ? "Failed to archive project" : "Failed to unarchive project",
    );
    if (result._tag === "Failure") return;
    if (archived !== (hiddenIslands[key] === true)) hideIsland(key);
  };
  // The agent an island's "Run script" runs in; its chat opens only once a script runs.
  const [scriptAgent, setScriptAgent] = useState<ScopedThreadRef | null>(null);
  const showIslandMenu = async (key: string, point: { x: number; y: number }) => {
    const checkouts = projectCheckouts.get(key) ?? [];
    const idle =
      islands
        .find((island) => island.key === key)
        ?.characters.filter((c) => isResting(c.facts) && !abducted.has(c.facts.key)) ?? [];
    const snoozedUntil = idleSnoozedUntil[key] ?? 0;
    const snoozed = snoozedUntil > Date.now();
    const island = islands.find((candidate) => candidate.key === key);
    const dismissed =
      island !== undefined &&
      idleDismissedAt[key] === latestReplyMs(island.characters.map((c) => c.facts));
    // Scripts run in an agent's terminal: the latest in the main checkout, else the latest here.
    const agents = (islands.find((island) => island.key === key)?.characters ?? [])
      .filter((c) => !c.facts.kid && !abducted.has(c.facts.key))
      .toSorted((a, b) => b.facts.lastReplyAt.localeCompare(a.facts.lastReplyAt));
    const scriptAgent = agents.find((c) => c.facts.worktreePath === null) ?? agents[0];
    const onMainland = mainland.has(key);
    const place = onMainland ? "the mainland" : "this island";
    const clicked = await showContextMenuFallback(
      [
        { id: "only", label: `Show only ${place}`, keyword: "Show only", icon: "eye" },
        { id: "hide", label: `Hide ${place}`, keyword: "Hide", icon: "eye-off" },
        { id: "zoom", label: `Zoom to ${place}`, keyword: "Zoom", icon: "zoom-in" },
        // The mainland has no project to script or remove.
        ...(onMainland
          ? []
          : [
              {
                id: "run-script",
                label: "Run script…",
                keyword: "Run",
                icon: "square-play",
                disabled: scriptAgent === undefined,
                separatorBefore: true,
              },
            ]),
        ...(islandPrefs[key]?.idleAlarmMinutes !== undefined
          ? [
              {
                id: "snooze-idle",
                label: snoozed
                  ? `Idle alarm snoozed until ${new Date(snoozedUntil).toLocaleTimeString([], {
                      hour: "numeric",
                      minute: "2-digit",
                    })}`
                  : dismissed
                    ? // Until the island works again, then it can go off anew.
                      "Idle alarm dismissed"
                    : "Snooze idle alarm",
                icon: "bell-off",
                // Nothing to snooze until the alarm goes off; a quieted one stays open to unsnooze.
                disabled: !snoozed && !dismissed && !idleAlarmed.has(key),
                separatorBefore: true,
                children: [
                  ...IDLE_SNOOZE_OPTIONS.map((option) => ({
                    id: `snooze-idle:${option.minutes}`,
                    label: option.label,
                  })),
                  ...(snoozed || dismissed
                    ? [{ id: "unsnooze-idle", label: "Unsnooze", separatorBefore: true }]
                    : []),
                ],
              },
            ]
          : []),
        {
          id: "archive-idle",
          label: `Archive ${idle.length} idle ${idle.length === 1 ? "agent" : "agents"}`,
          keyword: "Archive",
          icon: "archive",
          disabled: idle.length === 0,
          separatorBefore: true,
        },
        {
          id: "restore-archived",
          label: "Restore archived agent…",
          keyword: "Restore",
          icon: "archive-restore",
        },
        {
          id: "prefs",
          label: onMainland ? "Mainland preferences…" : "Island preferences…",
          keyword: "preferences",
          icon: "settings",
          separatorBefore: true,
        },
        // Hiding keeps the project; removing it drops the project and its threads.
        ...(onMainland
          ? []
          : [
              {
                id: "remove",
                label: "Remove project…",
                keyword: "Remove",
                icon: "trash",
                disabled: !canOperateIsland(checkouts),
              },
            ]),
      ],
      awayFromPointer(point),
    );
    if (clicked === "only") showOnlyIsland(key, projectOrder);
    else if (clicked === "run-script" && scriptAgent !== undefined)
      setScriptAgent(scriptAgent.facts.ref);
    else if (clicked === "remove")
      void removeIsland(checkouts, projectTitles.get(key) ?? "Project");
    else if (clicked === "hide") hideIsland(key);
    else if (clicked === "zoom") setZoomTo({ key });
    else if (clicked === "prefs") setPrefsOn(key);
    else if (clicked?.startsWith("snooze-idle:")) {
      snoozeIdleAlarm(key, Number(clicked.slice("snooze-idle:".length)));
    } else if (clicked === "unsnooze-idle") {
      setIdleSnoozedUntil(({ [key]: _, ...rest }) => rest);
      setIdleDismissedAt(({ [key]: _, ...rest }) => rest);
    } else if (clicked === "archive-idle") void archiveAll(idle);
    else if (clicked === "restore-archived") setRestoringOn(key);
  };

  const addProject = useAddProject(islandOf);
  const [importOpen, setImportOpen] = useState(false);
  // Stable, since the import dialog keys its scans on this array.
  const importEnvironmentIds = useMemo(
    () => (addProject.environmentId === null ? [] : [addProject.environmentId]),
    [addProject.environmentId],
  );
  const showOceanMenu = async (point: { x: number; y: number }) => {
    const clicked = await showContextMenuFallback(
      [
        ...(addProject.available
          ? [
              {
                id: "add-island",
                label: "Add new island (project)…",
                icon: "plus",
                disabled: addProject.picking,
              },
            ]
          : []),
        ...(addProject.environmentId !== null
          ? [
              {
                id: "import-islands",
                label: "Import from other apps…",
                description: "Claude, Codex, Orca…",
                icon: "download",
              },
            ]
          : []),
        { id: "islands", label: "Manage islands…", icon: "layout-grid" },
      ],
      awayFromPointer(point),
    );
    if (clicked === "add-island") void addProject.addProject();
    else if (clicked === "import-islands") setImportOpen(true);
    else if (clicked === "islands") openIslandsMenuAt(awayFromPointer(point));
  };

  const interruptTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const stopAll = async (characters: ReadonlyArray<WorldCharacter>) => {
    setPicked(new Set());
    const results = await Promise.all(
      characters
        .filter((c) => isStoppable(c.facts))
        .map(async (character) => ({
          character,
          result: await interruptTurn({
            environmentId: character.facts.ref.environmentId,
            input: { threadId: character.facts.ref.threadId },
          }),
        })),
    );
    const failed = results.flatMap(({ character, result }) =>
      result._tag === "Failure" ? [{ character, error: squashAtomCommandFailure(result) }] : [],
    );
    const first = failed[0];
    if (first !== undefined) {
      toastManager.add({
        type: "error",
        title:
          failed.length === 1
            ? `Could not stop "${first.character.facts.title || "Untitled thread"}"`
            : `Could not stop ${failed.length} agents`,
        description: first.error instanceof Error ? first.error.message : undefined,
      });
    }
  };

  const updateMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  // The new title arrives on the thread shell, like the bubble's regenerate button.
  const regenerateTitle = async (character: WorldCharacter) => {
    const result = await updateMetadata({
      environmentId: character.facts.ref.environmentId,
      input: { threadId: character.facts.ref.threadId, regenerateTitle: true },
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: `Could not regenerate the title of "${character.facts.title || "Untitled thread"}"`,
        description: error instanceof Error ? error.message : undefined,
      });
    }
  };

  // Each finished subagent becomes an agent of its own; the server refuses busy ones.
  const breakOut = async (subagents: ReadonlyArray<CharacterFacts>) => {
    const results = await Promise.all(
      subagents.map((subagent) =>
        updateMetadata({
          environmentId: subagent.ref.environmentId,
          input: { threadId: subagent.ref.threadId, detachFromParent: true },
        }),
      ),
    );
    const failures = results.filter((result) => result._tag === "Failure");
    const first = failures[0];
    if (first === undefined) return;
    const error = squashAtomCommandFailure(first);
    toastManager.add({
      type: "error",
      title:
        failures.length === 1
          ? "Could not break out a subagent"
          : `Could not break out ${failures.length} subagents`,
      description: error instanceof Error ? error.message : undefined,
    });
  };

  // The map's menu archives only after asking, the way the chat's archive button does.
  const confirmAndArchiveAll = async (
    chosen: ReadonlyArray<WorldCharacter>,
    chosenExtras: ReadonlyArray<CharacterFacts> = [],
  ) => {
    if (!(await confirmArchive(null, chosen.length + chosenExtras.length))) return;
    await archiveAll(chosen, chosenExtras);
  };

  const showMenu = async (character: WorldCharacter, point: { x: number; y: number }) => {
    const all = islands.flatMap((island) => island.characters);
    const group =
      picked.has(character.facts.key) && picked.size > 1
        ? all.filter((c) => picked.has(c.facts.key))
        : null;
    if (group !== null) {
      const running = group.filter((c) => isStoppable(c.facts)).length;
      const clicked = await showContextMenuFallback(
        [
          {
            id: "stop",
            label: "Stop",
            trailing: String(running),
            icon: "circle-stop",
            disabled: running === 0,
          },
          {
            id: "archive",
            label: "Archive",
            trailing: String(group.length),
            icon: "archive",
          },
        ],
        awayFromPointer(point),
      );
      if (clicked === "stop") void stopAll(group);
      else if (clicked === "archive") void confirmAndArchiveAll(group);
      return;
    }
    const shell = readThreadShell(character.facts.ref);
    const regenerating = shell?.titleRegeneration != null;
    // A provider-native subagent takes no messages, so there is nothing to say to it.
    const takesMessages = shell === null || !isProviderNativeSubagentThread(shell.source);
    const neighbours =
      islands.find((island) => island.key === character.facts.projectKey)?.characters ?? [];
    // The other agents on its island, not subagents or ones already leaving.
    const others = neighbours.filter(
      (c) => c.facts.key !== character.facts.key && !c.facts.kid && !abducted.has(c.facts.key),
    );
    // Every subagent of this agent, including the ones drawn as its single figure.
    const members = (collapsed.subagentsOf.get(character.facts.key) ?? []).filter(
      (fact) => !abducted.has(fact.key),
    );
    const visibleSubagents = neighbours.filter((c) =>
      members.some((fact) => fact.key === c.facts.key),
    );
    const hiddenSubagents = members.filter(
      (fact) => !visibleSubagents.some((c) => c.facts.key === fact.key),
    );
    const idleVisibleSubagents = visibleSubagents.filter((c) => isResting(c.facts));
    const idleHiddenSubagents = hiddenSubagents.filter(isResting);
    const idleSubagentCount = idleVisibleSubagents.length + idleHiddenSubagents.length;
    // An agent breaks out all of its subagents; a subagent figure, the ones it stands for.
    const family = character.facts.kid
      ? (collapsed.subagentsOf.get(character.facts.parentKey ?? "") ?? [character.facts]).filter(
          (fact) => !abducted.has(fact.key),
        )
      : members;
    const breakable = family.filter(
      (fact) => !["working", "approval", "input"].includes(fact.status) && !fact.hasWorkingKids,
    );
    // The camera looks from +x+z and never turns, so x - z grows to the right of the screen.
    const screenX = (c: WorldCharacter) => c.placement.position[0] - c.placement.position[2];
    const toTheLeft = others.filter((c) => screenX(c) < screenX(character));
    const clicked = await showContextMenuFallback(
      [
        { id: "open", label: "Open chat", icon: "message-square" },
        ...(VOICE_INPUT_ENABLED && takesMessages
          ? [
              {
                id: "voice",
                label: "Send voice command",
                icon: "mic",
                disabled: !voiceInputSupported(),
              },
            ]
          : []),
        ...(readEnvironmentSupportsTitleRegeneration(character.facts.ref.environmentId)
          ? [
              {
                id: "regenerate-title",
                label: regenerating ? "Regenerating…" : "Regenerate title",
                icon: "refresh-cw",
                disabled: regenerating,
              },
            ]
          : []),
        ...(family.length > 0 &&
        readEnvironmentSupportsSubagentDetach(character.facts.ref.environmentId)
          ? [
              {
                id: "break-out",
                label: family.length === 1 ? "Break out subagent" : "Break out subagents",
                icon: "split",
                trailing: String(breakable.length),
                disabled: breakable.length === 0,
              },
            ]
          : []),
        {
          id: "stop",
          label: "Stop",
          icon: "circle-stop",
          disabled: !isStoppable(character.facts),
          separatorBefore: true,
        },
        {
          id: "archive-menu",
          label: "Archive",
          icon: "archive",
          children: [
            { id: "archive", label: "This agent" },
            // A subagent's menu offers no subagents of its own.
            ...(character.facts.kid
              ? []
              : [
                  {
                    id: "archive-subagents",
                    label: "Subagents",
                    trailing: String(members.length),
                    disabled: members.length === 0,
                    separatorBefore: true,
                  },
                  {
                    id: "archive-idle-subagents",
                    label: "Idle subagents",
                    trailing: String(idleSubagentCount),
                    disabled: idleSubagentCount === 0,
                  },
                ]),
            {
              id: "archive-others",
              label: "Others",
              trailing: String(others.length),
              disabled: others.length === 0,
              separatorBefore: character.facts.kid,
            },
            {
              id: "archive-left",
              label: "To the left",
              trailing: String(toTheLeft.length),
              disabled: toTheLeft.length === 0,
            },
            {
              id: "archive-all",
              label: "All agents",
              trailing: String(others.length + 1),
            },
          ],
        },
      ],
      awayFromPointer(point),
    );
    if (clicked === "open") openChat(character);
    else if (clicked === "stop") void stopAll([character]);
    else if (clicked === "archive") void confirmAndArchiveAll([character]);
    else if (clicked === "archive-subagents")
      void confirmAndArchiveAll(visibleSubagents, hiddenSubagents);
    else if (clicked === "archive-idle-subagents")
      void confirmAndArchiveAll(idleVisibleSubagents, idleHiddenSubagents);
    else if (clicked === "archive-others") void confirmAndArchiveAll(others);
    else if (clicked === "archive-left") void confirmAndArchiveAll(toTheLeft);
    else if (clicked === "archive-all") void confirmAndArchiveAll([character, ...others]);
    else if (clicked === "regenerate-title") void regenerateTitle(character);
    else if (clicked === "break-out") void breakOut(breakable);
    else if (clicked === "voice") {
      setPicked(new Set());
      setListenKey(character.facts.key);
      setBubbleKey(character.facts.key);
    }
  };
  const pressedAt = useRef<{ x: number; y: number } | null>(null);
  // A click on the sea or an island's ground closes the bubbles; the end of a pan does not.
  const clickGround = (event: MouseEvent) => {
    const start = pressedAt.current;
    if (start === null) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) <= 4) {
      setBubbleKey(null);
      setPicked(new Set());
      setNewAgent(null);
      closeManager();
      if (selectedKey !== null && (event.metaKey || event.ctrlKey)) onClosePanel();
    }
  };

  // Hovering an island tags its characters with their thread titles;
  // the one under the pointer comes to the front. Clicking it shows the full title.
  // The character whose chat is open keeps its tag, a bigger one, hovered or not.
  const [hoveredIsland, setHoveredIsland] = useState<string | null>(null);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const onHover = (character: WorldCharacter, point: { x: number; y: number } | null) => {
    if (point !== null) setHoveredKey(character.facts.key);
    else setHoveredKey((current) => (current === character.facts.key ? null : current));
  };
  const chatCharacter = islands
    .flatMap((island) => island.characters)
    .find((character) => character.facts.key === chatKey);
  // The chat header's archive button goes through archiveAll, so the agent leaves by saucer.
  const archiveChat = useRef(async () => {});
  useEffect(() => {
    archiveChat.current = async () => {
      if (chatCharacter !== undefined) await archiveAll([chatCharacter]);
    };
  });
  // The open chat's island gets wider shallows, so it stands out.
  const chatIsland = chatCharacter?.facts.projectKey ?? null;
  const bounds = useMemo(() => archipelagoBounds(islands, chatIsland), [islands, chatIsland]);
  const chatCharacterKey = chatCharacter?.facts.key ?? null;
  useEffect(() => {
    if (chatCharacterKey === null) return;
    const { setArchiveChatAgent } = useWorldModeStore.getState();
    setArchiveChatAgent(() => archiveChat.current());
    return () => setArchiveChatAgent(null);
  }, [archiveChat, chatCharacterKey]);
  // A lone subagent tags only under the pointer, so it doesn't crowd its agent.
  // The one figure that stands for several shows its count with the other titles.
  const tagged = [
    ...(islands.find((island) => island.key === hoveredIsland)?.characters ?? []).filter(
      (character) =>
        !character.facts.kid ||
        character.facts.subagentCount > 1 ||
        character.facts.key === hoveredKey,
    ),
    ...(chatCharacter !== undefined && chatCharacter.facts.projectKey !== hoveredIsland
      ? [chatCharacter]
      : []),
  ].filter((character) => character.facts.key !== bubble?.facts.key);
  // Empty spots on the hovered island get a start button for a new agent.
  const [newAgent, setNewAgent] = useState<{
    readonly islandKey: string;
    readonly slotIndex: number;
    readonly position: Vec3;
  } | null>(null);
  // The island's draft, left by a bubble closed before its agent started.
  const newAgentDraft = useNewAgentDraftStore((state) =>
    newAgent === null ? null : (state.drafts[newAgent.islandKey] ?? null),
  );
  // A saucer over the island hides the manager's tag, but never the new-agent buttons: the
  // buttons draw over the canvas, so they cover part of the ship briefly, and hiding them
  // meant nobody could start an agent for the whole animation.
  const hoveredLeaving = hoveredIsland !== null && leaving.has(hoveredIsland);
  const newAgentSpots = useMemo(() => {
    const island = islands.find((i) => i.key === hoveredIsland);
    if (island === undefined) return [];
    // A pile where a walker's copy still stands looks taken, so it offers no new agent.
    const standing = island.characters.flatMap((c) => {
      const at = ghosts.get(c.facts.key);
      return at === undefined ? [] : [at];
    });
    return freePiles(island, definition)
      .filter((pile) => !standing.some((at) => nearSlot(island, definition, pile.slotIndex, at)))
      .map((pile) => ({
        key: `${island.key}#${pile.slotIndex}`,
        islandKey: island.key,
        ...pile,
      }));
  }, [definition, islands, hoveredIsland, ghosts]);
  // Zoomed out too far for those, one button in the middle of the lawn stands in for them.
  const newAgentCenter = useMemo(() => {
    const island = islands.find((i) => i.key === hoveredIsland);
    const spot = islandSpots.find((s) => s.key === hoveredIsland);
    if (island === undefined || spot === undefined || newAgentSpots.length === 0) return null;
    const lawn = island.definition.terrain.find((patch) => patch.kind === "grass");
    const position: Vec3 =
      lawn === undefined
        ? [spot.x, island.offset[1] + NEW_AGENT_CENTER_HEIGHT, spot.z]
        : [
            island.offset[0] + lawn.center[0],
            island.offset[1] + NEW_AGENT_CENTER_HEIGHT,
            island.offset[2] + lawn.center[1],
          ];
    return { key: `${island.key}#center`, islandKey: island.key, position };
  }, [islands, islandSpots, hoveredIsland, newAgentSpots.length]);
  const newAgentTracked = useMemo(
    () => (newAgentCenter === null ? newAgentSpots : [...newAgentSpots, newAgentCenter]),
    [newAgentSpots, newAgentCenter],
  );
  // The new-thread shortcut asks for an island, then opens the bubble at its
  // first free pile and brings that into view.
  const pickingProject = useWorldModeStore((state) => state.pickingProject);
  const setPickingProject = useWorldModeStore((state) => state.setPickingProject);
  const [reveal, setReveal] = useState<{
    readonly islandKey: string;
    readonly position: Vec3;
  } | null>(null);
  // Archived islands are not offered for new agents unless every island is archived.
  const pickableIslands = useMemo(() => {
    const open = islands.filter((island) => projectArchived.get(island.key) !== true);
    return open.length > 0 ? open : islands;
  }, [islands, projectArchived]);
  const startOnIsland = (key: string) => {
    setPickingProject(false);
    const island = islands.find((i) => i.key === key);
    const pile = island === undefined ? undefined : freePiles(island, definition)[0];
    if (pile === undefined) return;
    setBubbleKey(null);
    setNewAgent({ islandKey: key, ...pile });
    setReveal({ islandKey: key, position: pile.position });
  };
  // With one island there is nothing to pick.
  const skipPicker = useEffectEvent(() => {
    const only = pickableIslands.length === 1 ? pickableIslands[0] : undefined;
    if (only !== undefined) startOnIsland(only.key);
  });
  useEffect(
    () =>
      useWorldModeStore.subscribe((state, previous) => {
        if (state.pickingProject && !previous.pickingProject) skipPicker();
      }),
    [],
  );
  // A picker left open when the world closes would show again on its return.
  useEffect(() => () => setPickingProject(false), [setPickingProject]);
  const spotRefs = useRef(new Map<string, HTMLButtonElement>());
  const moveSpots = useCallback((points: ReadonlyArray<ScreenPoint>) => {
    // Zoomed out, the pile buttons would pile onto each other: show the lawn's
    // single button instead until they sit clearly apart.
    const piles = points.filter((point) => !point.key.endsWith("#center"));
    let closest = Infinity;
    for (const [index, a] of piles.entries()) {
      for (const b of piles.slice(index + 1)) {
        closest = Math.min(closest, Math.hypot(a.x - b.x, a.y - b.y));
      }
    }
    const apart = closest >= SPOT_MIN_SPACING_PX;
    for (const point of points) {
      const spot = spotRefs.current.get(point.key);
      if (spot === undefined) continue;
      spot.style.transform = `translate(${point.x}px, ${point.y}px)`;
      const visible = point.key.endsWith("#center") ? !apart : apart;
      spot.style.visibility = visible ? "visible" : "hidden";
    }
  }, []);
  // Islands whose project folder is gone get an alert over their sign.
  const missingFolders = useMemo(() => {
    const lostOn = new Map<string, Array<(typeof missingProjects)[number]>>();
    for (const project of missingProjects) {
      const island = islandOf.get(
        scopedProjectKey({ environmentId: project.environmentId, projectId: project.id }),
      );
      if (island !== undefined) lostOn.set(island, [...(lostOn.get(island) ?? []), project]);
    }
    return islands.flatMap((island) => {
      const lost = lostOn.get(island.key);
      if (lost === undefined) return [];
      const sign = island.definition.archipelago.sign.position;
      const position: Vec3 = [
        island.offset[0] + sign[0],
        island.offset[1] + sign[1] + SIGN_TOP + 0.6,
        island.offset[2] + sign[2],
      ];
      return [{ key: island.key, projects: lost, position }];
    });
  }, [missingProjects, islandOf, islands]);
  const missingFolderRefs = useRef(new Map<string, HTMLDivElement>());
  const moveMissingFolders = useCallback((points: ReadonlyArray<ScreenPoint>) => {
    for (const point of points) {
      const pill = missingFolderRefs.current.get(point.key);
      if (pill !== undefined) pill.style.transform = `translate(${point.x}px, ${point.y}px)`;
    }
  }, []);
  // A rippling idle island gets a popover over its middle to dismiss or snooze the alarm.
  const idleAlarms = useMemo(
    () =>
      islandSpots.flatMap((spot) => {
        const minutes = islandPrefs[spot.key]?.idleAlarmMinutes;
        if (!idleAlarmed.has(spot.key) || minutes === undefined) return [];
        const island = islands.find((candidate) => candidate.key === spot.key)!;
        const position: Vec3 = [spot.x, island.offset[1] + IDLE_ALARM_HEIGHT, spot.z];
        return [{ key: spot.key, minutes, position }];
      }),
    [islandSpots, islandPrefs, idleAlarmed, islands],
  );
  const idleAlarmRefs = useRef(new Map<string, HTMLDivElement>());
  const moveIdleAlarms = useCallback((points: ReadonlyArray<ScreenPoint>) => {
    for (const point of points) {
      const alarm = idleAlarmRefs.current.get(point.key);
      if (alarm !== undefined) alarm.style.transform = `translate(${point.x}px, ${point.y}px)`;
    }
  }, []);
  const dismissIdleAlarm = (key: string) => {
    const island = islands.find((candidate) => candidate.key === key);
    if (island === undefined) return;
    const at = latestReplyMs(island.characters.map((c) => c.facts));
    setIdleDismissedAt((dismissed) => ({ ...dismissed, [key]: at }));
  };
  const snoozeIdleAlarm = (key: string, minutes: number) =>
    setIdleSnoozedUntil((snoozed) => ({ ...snoozed, [key]: Date.now() + minutes * 60_000 }));
  const openSurfacesOf = (ref: ScopedThreadRef) => {
    setBubbleKey(null);
    closeManager();
    void onOpenSurfaces(ref);
  };
  const createIdleThread = useCreateIdleWorldThread();
  // Surfaces belong to a thread: a worktree's latest one, else a new idle thread made there.
  const openWorktreeSurfaces = async (islandKey: string, worktree: WorktreeSurfacesTarget) => {
    const worktreePath = worktree.inProjectFolder ? null : worktree.path;
    const existing =
      latestThreadIn(
        islands.find((island) => island.key === islandKey),
        worktreePath,
        worktree.path,
      ) ??
      // Only recent threads walk the world, so a quiet worktree, the main one most often,
      // falls back to any of its island's threads that worked there.
      latestShellIn(threads, islandOf, islandKey, worktreePath, worktree.path);
    if (existing !== null) return openSurfacesOf(existing);
    const project = projects.find(
      (candidate) =>
        candidate.environmentId === worktree.environmentId &&
        candidate.workspaceRoot === worktree.cwd,
    );
    try {
      if (project === undefined) throw new Error("The worktree's project is gone.");
      const ref = {
        environmentId: project.environmentId,
        threadId: await createIdleThread(
          { environmentId: project.environmentId, projectId: project.id },
          { branch: worktree.branch, worktreePath },
          worktree.branch,
        ),
      };
      // The thread route closes on a thread the client hasn't heard of yet.
      if (await waitForThreadShell(ref)) openSurfacesOf(ref);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Could not open surfaces",
        description: error instanceof Error ? error.message : undefined,
      });
    }
  };
  const newAgentRef = useRef<HTMLDivElement>(null);
  const managerRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const visibleArea = useCallback((): VisibleArea | null => {
    const container = containerRef.current;
    if (container === null) return null;
    return {
      width: container.clientWidth,
      height: container.clientHeight,
      covered: coveredOf(container.getBoundingClientRect(), panel(), bars()),
    };
  }, [panel, bars]);
  // A walk under an open bubble: the map shows the whole path, with room for the bubble on the
  // side it keeps. A bubble dragged or resized by hand is let go, keeping its size.
  const [bubbleRelease, setBubbleRelease] = useState(0);
  const showWalk = (points: ReadonlyArray<Vector3>, side: BubbleSide) => {
    const bubble = bubbleRef.current?.firstElementChild as HTMLElement | null | undefined;
    if (bubble == null) return;
    const byHand = `[${BUBBLE_MOVED_ATTRIBUTE}], [${BUBBLE_RESIZED_ATTRIBUTE}]`;
    if (bubble.querySelector(byHand) !== null) setBubbleRelease((count) => count + 1);
    const size = { width: bubble.offsetWidth, height: bubble.offsetHeight };
    showBeside.current?.(points, size, side);
  };
  const moveBubble = useBubblePlacement(
    bubbleRef,
    visibleArea,
    bubble?.facts.key ?? null,
    makeRoom,
    showWalk,
  );
  const moveNewAgent = useBubblePlacement(
    newAgentRef,
    visibleArea,
    newAgent === null ? null : NEW_AGENT_KEY,
  );
  const moveManager = useBubblePlacement(managerRef, visibleArea, managerKeys[0] ?? null, makeRoom);
  // The map zooms on wheel; overlays pass it on so that keeps working under the pointer.
  const forwardWheel = (event: React.WheelEvent) =>
    containerRef.current
      ?.querySelector("canvas")
      ?.dispatchEvent(new WheelEvent("wheel", event.nativeEvent));
  // A press anywhere outside the bubble closes it. The canvas and name tags decide
  // for themselves: a character click keeps or switches, empty ground closes.
  const bubbleOpen = bubbleKey !== null;
  useEffect(() => {
    if (!bubbleOpen) return;
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target === null || bubbleRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest(PORTALED_LAYERS)) return;
      if (containerRef.current?.querySelector("canvas")?.contains(target)) return;
      if ([...tagRefs.current.values()].some((tag) => tag.contains(target))) return;
      setBubbleKey(null);
    };
    document.addEventListener("pointerdown", closeOutside, true);
    return () => document.removeEventListener("pointerdown", closeOutside, true);
  }, [bubbleOpen]);
  // Same for the new-agent bubble, which leaves a typed task as the island's draft.
  // Presses on the canvas go through clickGround, so dragging the map keeps it open, and
  // presses in the chat and surfaces frame leave it be: only the world closes it.
  const newAgentOpen = newAgent !== null;
  useEffect(() => {
    if (!newAgentOpen) return;
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target === null || newAgentRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest(`${PORTALED_LAYERS}, [data-world-frame]`))
        return;
      if (containerRef.current?.querySelector("canvas")?.contains(target)) return;
      setNewAgent(null);
    };
    document.addEventListener("pointerdown", closeOutside, true);
    return () => document.removeEventListener("pointerdown", closeOutside, true);
  }, [newAgentOpen, setNewAgent]);

  // And the manager's, which keeps a question it is waiting on (see closeManager).
  const managerOpen = manager?.open === true;
  const closeManagerOutside = useEffectEvent(() => closeManager());
  useEffect(() => {
    if (!managerOpen) return;
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target === null || managerRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest(PORTALED_LAYERS)) return;
      if (containerRef.current?.querySelector("canvas")?.contains(target)) return;
      closeManagerOutside();
    };
    document.addEventListener("pointerdown", closeOutside, true);
    return () => document.removeEventListener("pointerdown", closeOutside, true);
  }, [managerOpen]);

  // The hovered island's manager gets a tag too, unless his popover is open over him.
  const managerTagKey =
    !managersOn ||
    hoveredIsland === null ||
    hoveredLeaving ||
    (manager?.islandKey === hoveredIsland && manager.open)
      ? null
      : `manager:${hoveredIsland}`;
  const tagRefs = useRef(new Map<string, HTMLDivElement>());
  const moveTags = useCallback((points: ReadonlyArray<ScreenPoint>) => {
    const sizes = new Map<string, { width: number; height: number }>();
    for (const [key, tag] of tagRefs.current) {
      const label = tag.firstElementChild as HTMLElement | null;
      if (label !== null) sizes.set(key, { width: label.offsetWidth, height: label.offsetHeight });
    }
    const lifted = layoutTags(points, sizes);
    for (const point of points) {
      const tag = tagRefs.current.get(point.key);
      const bottom = lifted.get(point.key);
      if (tag !== undefined && bottom !== undefined) {
        tag.style.transform = `translate(${point.x}px, ${bottom}px)`;
      }
    }
  }, []);

  const [drawn, setDrawn] = useState(false);

  return (
    // Isolated so its overlays (tags, buttons, bubbles) stack under the chat panel.
    <div ref={containerRef} className="relative isolate size-full">
      <Canvas
        // Fades in once drawn, over the layout's sea blue, so the first look is never a flash
        // of whatever sky the hour has.
        className={cn("transition-opacity duration-500", !drawn && "opacity-0")}
        onCreated={() => requestAnimationFrame(() => setDrawn(true))}
        frameloop="demand"
        dpr={[1, 1.5]}
        // CustomToneMapping is ACES plus the contrast slider; see scene/contrast.
        // The stencil keeps overlapping ground shadows from stacking; see SHADOW_STENCIL.
        gl={{ antialias: true, toneMapping: CustomToneMapping, stencil: true }}
        orthographic
        camera={{ position: [18, 20, 18], zoom: 42, near: -1000, far: 2000 }}
        events={nearPlaneEvents}
        onPointerDown={(event) => {
          pressedAt.current = { x: event.clientX, y: event.clientY };
        }}
        onPointerMissed={clickGround}
      >
        {/* The time of day: lights, sky, and when lamps come on (see scene/daylight). */}
        <WorldDaylight>
          <WorldControls
            bounds={bounds}
            islands={islandSpots}
            panel={panel}
            bars={bars}
            focusKey={shownChatKey}
            roots={roots}
            signs={signs}
            zoomTo={zoomTo}
            holdViewOnClose={holdViewOnClose}
            keepInView={keepInView}
            showBeside={showBeside}
            makeRoom={makeRoom}
            reveal={reveal}
            layout={islandLayout}
          />
          <FollowTracker
            roots={roots}
            keys={bubble === null ? [] : [bubble.facts.key]}
            hatted={hatted}
            outline
            onMove={moveBubble}
          />
          <FollowTracker
            roots={roots}
            keys={[
              ...tagged.map((c) => c.facts.key),
              ...(managerTagKey === null ? [] : [managerTagKey]),
            ]}
            hatted={hatted}
            onMove={moveTags}
          />
          <FollowTracker roots={roots} keys={managerKeys} hatted={NO_HATS} onMove={moveManager} />
          <PointTracker points={newAgentTracked} onMove={moveSpots} />
          <PointTracker points={missingFolders} onMove={moveMissingFolders} />
          <PointTracker points={idleAlarms} onMove={moveIdleAlarms} />
          <PointTracker
            points={newAgent === null ? [] : [{ key: NEW_AGENT_KEY, position: newAgent.position }]}
            onMove={moveNewAgent}
          />
          <IslandHoverTracker
            target={containerRef}
            islands={islandSpots}
            onChange={setHoveredIsland}
          />
          <AmbientTicker fps={ambientFps} />
          {/* Far wider than any archipelago, so the water never ends on screen. */}
          {/* Islands and characters stop their clicks, so only open water reaches here. */}
          {/* Its handlers make it a hit, so it takes the clicks onPointerMissed would get. */}
          <mesh
            geometry={geometry.plane}
            rotation-x={-Math.PI / 2}
            position-y={-0.25}
            scale={4000}
            onClick={(event) => clickGround(event.nativeEvent)}
            onContextMenu={(event) => {
              event.stopPropagation();
              event.nativeEvent.preventDefault();
              void showOceanMenu({ x: event.nativeEvent.clientX, y: event.nativeEvent.clientY });
            }}
          >
            <meshLambertMaterial color={palette.water} />
          </mesh>
          <WhaleSightings islands={islandSpots} config={definition.archipelago.whales} />
          {islands.map((island) => {
            // Everyone there archived: once the saucer has left, the island stays
            // washed out until new work lands. The mainland is land either way.
            const faded =
              island.characters.length === 0 &&
              !leaving.has(island.key) &&
              !mainland.has(island.key);
            const plate = islandPlate(island.key, islandPrefs[island.key]);
            return (
              <FadedContext key={island.key} value={faded}>
                <IslandMotion
                  position={island.offset}
                  leaving={layout.leaving.has(island.key)}
                  appear={layout.appearing.has(island.key)}
                  onSunk={(isSunk) => onIslandSunk.current(island.key, isSunk)}
                  // A prop or limb in front of a character is hit first; the character still wins.
                  onClick={(event) => {
                    if (hitsCharacter(event)) return;
                    // Stopped, so the sea under the island doesn't take it too.
                    event.stopPropagation();
                    clickGround(event.nativeEvent);
                  }}
                  onContextMenu={(event) => {
                    if (hitsCharacter(event)) return;
                    event.stopPropagation();
                    event.nativeEvent.preventDefault();
                    void showIslandMenu(island.key, {
                      x: event.nativeEvent.clientX,
                      y: event.nativeEvent.clientY,
                    });
                  }}
                >
                  {mainland.has(island.key) ? (
                    <MainlandCoast definition={island.definition} />
                  ) : null}
                  <Island
                    definition={island.definition}
                    furniture={buildFurniture(island.definition, island.characters)}
                    ripple={
                      island.ripple ||
                      freshIslands.keys.has(island.key) ||
                      finishedIslands.has(island.key)
                        ? "plain"
                        : idleAlarmed.has(island.key)
                          ? "wavy"
                          : null
                    }
                    wide={island.key === chatIsland}
                  />
                  {/* The sign names the project, so it keeps its colours on an empty island. */}
                  <FadedContext value={false}>
                    <Sign
                      slot={island.definition.archipelago.sign}
                      project={projectRecords.get(island.key)!}
                      text={projectTitles.get(island.key) ?? "Project"}
                      color={plate}
                      branches={signStats.get(island.key)?.branches ?? 0}
                      pullRequests={signStats.get(island.key)?.pullRequests ?? 0}
                      hideCounts={mainland.has(island.key)}
                      hideIcon={mainland.has(island.key)}
                      onListClick={(point) => {
                        // The sign is on the canvas, so it is not a press outside the bubbles.
                        setBubbleKey(null);
                        setNewAgent(null);
                        closeManager();
                        setListOn({ key: island.key, point });
                      }}
                      onPullRequestsClick={(point) => {
                        setBubbleKey(null);
                        setNewAgent(null);
                        closeManager();
                        setPullRequestsOn({ key: island.key, point });
                      }}
                      onBoardClick={(point) => {
                        // The sign is on the canvas, so it is not a press outside the bubbles.
                        setBubbleKey(null);
                        setNewAgent(null);
                        closeManager();
                        void showIslandMenu(island.key, point);
                      }}
                      onPrefsClick={() => {
                        setBubbleKey(null);
                        setNewAgent(null);
                        closeManager();
                        setPrefsOn(island.key);
                      }}
                      ref={(sign) => {
                        if (sign === null) signs.current.delete(island.key);
                        else signs.current.set(island.key, sign);
                      }}
                    />
                  </FadedContext>
                  {/* Like the sign, he keeps his colours on an empty island. */}
                  {managersOn ? (
                    <FadedContext value={false}>
                      <Manager
                        definition={island.definition}
                        ground={groundHeight(island.definition)}
                        scale={definition.movement.characterScale}
                        thinking={manager?.islandKey === island.key && managerStatus === "thinking"}
                        asking={
                          manager?.islandKey === island.key &&
                          !manager.open &&
                          managerStatus === "asking"
                        }
                        hair={plate}
                        callTarget={
                          calling?.islandKey === island.key
                            ? () =>
                                calling.agentKey === null
                                  ? null
                                  : (roots.current.get(calling.agentKey) ?? null)
                            : null
                        }
                        onSelect={() => toggleManager(island.key)}
                        rootKey={`manager:${island.key}`}
                        onRoot={registerRoot}
                      />
                    </FadedContext>
                  ) : null}
                  {island.characters
                    .filter((character) => !abducted.has(character.facts.key))
                    .map((character) => {
                      const look = lookOf(island, character.facts);
                      return (
                        <Character
                          key={character.facts.key}
                          character={character}
                          startAt={landedAt.get(character.facts.key)}
                          shades={palette.families[look.hue]!}
                          hat={look.hat}
                          obstacles={islandObstacles(island.definition)}
                          ground={groundHeight(island.definition)}
                          surface={surfaceAt(island.definition)}
                          movement={definition.movement}
                          selected={
                            character.facts.key === (bubble?.facts.key ?? ringKey) ||
                            picked.has(character.facts.key)
                          }
                          onSelect={selectCharacter}
                          onOpen={openChat}
                          onPick={togglePicked}
                          onMenu={(target, point) => void showMenu(target, point)}
                          onRoot={registerRoot}
                          onHover={onHover}
                          onGhost={registerGhost}
                        />
                      );
                    })}
                </IslandMotion>
              </FadedContext>
            );
          })}
          {abductions.map((abduction) => (
            <Abduction
              key={abduction.id}
              figures={abduction.figures}
              arriving={abduction.arriving !== undefined}
              onLanded={() =>
                setAbductions((all) =>
                  all.map((a) =>
                    a.id === abduction.id && a.arriving !== undefined
                      ? { ...a, arriving: { ...a.arriving, landed: true } }
                      : a,
                  ),
                )
              }
              onDone={() => setAbductions((all) => all.filter((a) => a.id !== abduction.id))}
            />
          ))}
        </WorldDaylight>
      </Canvas>
      {bubble !== null && overlay !== null
        ? createPortal(
            // Positioned by FollowTracker on every drawn frame, above the character's head.
            <div ref={bubbleRef} className="pointer-events-none absolute top-0 left-0 z-30">
              {/* Untouchable itself: resizing shifts the frame inside off this box, and the part
                  of the box the frame left must not catch clicks meant to close the bubble. */}
              <div className="-translate-x-1/2 -translate-y-[calc(100%+0.75rem)]">
                {/* Keyed with the bubble, so another character's bubble opens unresized. */}
                <BubbleResizeFrame
                  key={`${bubble.facts.key}:${listenKey === bubble.facts.key}`}
                  sizing={CHAT_BUBBLE_SIZING}
                  release={bubbleRelease}
                >
                  <WorldBubble
                    facts={bubble.facts}
                    listen={listenKey === bubble.facts.key}
                    hue={lookOf(bubbleIsland, bubble.facts).hue}
                    onHueChange={(hue) => recolorFamily(bubbleIsland, bubble.facts.lookSeed, hue)}
                    onMainland={bubbleIsland !== undefined && mainland.has(bubbleIsland.key)}
                    onClose={() => setBubbleKey(null)}
                    onExpand={() => openChat(bubble)}
                    onOpenParent={
                      bubble.facts.parentKey === null
                        ? undefined
                        : () => setBubbleKey(bubble.facts.parentKey)
                    }
                    onArchived={() => {
                      setBubbleKey(null);
                      abduct([bubble]);
                    }}
                  />
                </BubbleResizeFrame>
              </div>
            </div>,
            overlay,
          )
        : null}
      {newAgentSpots.map((spot) => (
        // Positioned by PointTracker on drawn frames, over the empty pile.
        <button
          key={spot.key}
          type="button"
          ref={(button) => {
            if (button === null) spotRefs.current.delete(spot.key);
            else spotRefs.current.set(spot.key, button);
          }}
          aria-label={`Start a new agent on ${projectTitles.get(spot.islandKey) ?? "this island"}`}
          // Under the name tags and popovers: a pile sits right below a miner's head.
          // Only the circle takes the pointer; the button's own box sits off it.
          className="pointer-events-none invisible absolute top-0 left-0 z-0"
          onWheel={forwardWheel}
          onClick={() => {
            setBubbleKey(null);
            closeManager();
            setNewAgent({
              islandKey: spot.islandKey,
              slotIndex: spot.slotIndex,
              position: spot.position,
            });
          }}
        >
          <span className="theme-light pointer-events-auto flex size-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-md ring-2 ring-background transition-transform hover:scale-110">
            <PlusIcon className="size-3.5" />
          </span>
        </button>
      ))}
      {newAgentCenter !== null ? (
        // Positioned by PointTracker with the pile buttons, and shown only when those are hidden.
        // Above the name tags and under the bubbles: zoomed out, a tag can sit on the lawn's middle.
        <button
          key={newAgentCenter.key}
          type="button"
          ref={(button) => {
            if (button === null) spotRefs.current.delete(newAgentCenter.key);
            else spotRefs.current.set(newAgentCenter.key, button);
          }}
          aria-label={`Start a new agent on ${projectTitles.get(newAgentCenter.islandKey) ?? "this island"}`}
          className="pointer-events-none invisible absolute top-0 left-0 z-[25]"
          onWheel={forwardWheel}
          onClick={() => {
            const pile = newAgentSpots[0];
            if (pile === undefined) return;
            setBubbleKey(null);
            closeManager();
            setNewAgent({
              islandKey: pile.islandKey,
              slotIndex: pile.slotIndex,
              position: pile.position,
            });
          }}
        >
          <span className="theme-light pointer-events-auto flex size-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-md ring-2 ring-background transition-transform hover:scale-110">
            <PlusIcon className="size-3.5" />
          </span>
        </button>
      ) : null}
      {missingFolders.map((spot) => (
        // Positioned by PointTracker on drawn frames, over the island's sign.
        <div
          key={spot.key}
          ref={(pill) => {
            if (pill === null) missingFolderRefs.current.delete(spot.key);
            else missingFolderRefs.current.set(spot.key, pill);
          }}
          className="pointer-events-none absolute top-0 left-0 z-10"
          onWheel={forwardWheel}
        >
          <div className="pointer-events-auto w-max -translate-x-1/2 -translate-y-full">
            <MissingFolderPill projects={spot.projects} />
          </div>
        </div>
      ))}
      {idleAlarms.map((alarm) => (
        // Positioned by PointTracker on drawn frames, over the island's middle. Above the name
        // tags, which would otherwise cover its buttons, and under the bubbles.
        <div
          key={alarm.key}
          ref={(element) => {
            if (element === null) idleAlarmRefs.current.delete(alarm.key);
            else idleAlarmRefs.current.set(alarm.key, element);
          }}
          className="pointer-events-none absolute top-0 left-0 z-20"
          onWheel={forwardWheel}
        >
          <div className="pointer-events-auto w-max -translate-x-1/2 -translate-y-1/2">
            <IdleAlarmPopover
              minutes={alarm.minutes}
              snoozeOptions={IDLE_SNOOZE_OPTIONS}
              onDismiss={() => dismissIdleAlarm(alarm.key)}
              onSnooze={(minutes) => snoozeIdleAlarm(alarm.key, minutes)}
            />
          </div>
        </div>
      ))}
      {newAgent !== null ? (
        <div ref={newAgentRef} className="pointer-events-none absolute top-0 left-0 z-30">
          {/* Untouchable itself, like the chat bubble's: its bubble takes the pointer. */}
          <div className="-translate-x-1/2 -translate-y-[calc(100%+0.75rem)]">
            <NewAgentBubble
              key={`${newAgent.islandKey}#${newAgent.slotIndex}`}
              islandName={projectTitles.get(newAgent.islandKey) ?? "this island"}
              project={projectRefs.get(newAgent.islandKey)!}
              draft={newAgentDraft}
              onClose={() => setNewAgent(null)}
              onLeave={(draft) => {
                const { keep, drop } = useNewAgentDraftStore.getState();
                if (draft.text.trim() === "") drop(newAgent.islandKey);
                else keep(newAgent.islandKey, draft);
              }}
              suggestedHue={suggestHue(
                islands.find((island) => island.key === newAgent.islandKey) ?? { hues: new Map() },
                palette.families.length,
              )}
              island={islands.find((island) => island.key === newAgent.islandKey) ?? null}
              onStarted={(thread) => {
                const { islandKey, slotIndex } = newAgent;
                useNewAgentDraftStore.getState().drop(islandKey);
                chooseHue(thread.ref.threadId, thread.hue);
                const island = islands.find((i) => i.key === islandKey);
                if (island !== undefined) arrive(island, slotIndex, thread);
                setRequested((all) =>
                  new Map(all).set(thread.key, {
                    area: definition.archipelago.newAgents.area,
                    slotIndex,
                  }),
                );
                setNewAgent(null);
                // An open chat moves on to the new agent, once the client has its
                // thread: the chat route closes on a thread it hasn't heard of.
                if (selectedKey !== null) {
                  void waitForThreadShell(thread.ref).then((found) => {
                    if (found) switchChat(thread);
                  });
                }
              }}
            />
          </div>
        </div>
      ) : null}
      {manager !== null ? (
        // Positioned by FollowTracker over the manager's head; hidden, not
        // unmounted, while he waits on an answer with the popover closed.
        <div
          ref={managerRef}
          className={cn(
            "pointer-events-none absolute top-0 left-0 z-30",
            !manager.open && "hidden",
          )}
        >
          <div className="pointer-events-auto -translate-x-1/2 -translate-y-[calc(100%+0.75rem)]">
            <ManagerBubble
              key={manager.islandKey}
              islandName={projectTitles.get(manager.islandKey) ?? "this island"}
              project={projectRefs.get(manager.islandKey)!}
              agents={(
                islands.find((island) => island.key === manager.islandKey)?.characters ?? []
              ).flatMap((character) =>
                character.facts.kid ||
                character.facts.ref.environmentId !==
                  projectRefs.get(manager.islandKey)?.environmentId
                  ? []
                  : [
                      {
                        key: character.facts.key,
                        ref: character.facts.ref,
                        title: character.facts.title,
                        worktreePath: character.facts.worktreePath,
                        lastReplyAt: character.facts.lastReplyAt,
                        working: character.facts.status === "working",
                      },
                    ],
              )}
              suggestedHue={suggestHue(
                islands.find((island) => island.key === manager.islandKey) ?? { hues: new Map() },
                palette.families.length,
              )}
              onStatus={setManagerStatus}
              onClose={closeManager}
              onCancel={() => setManager(null)}
              onCall={(agentKey) => setCalling({ islandKey: manager.islandKey, agentKey })}
              onStarted={(thread) => {
                chooseHue(thread.ref.threadId, thread.hue);
                const island = islands.find((i) => i.key === manager.islandKey);
                const pile = island === undefined ? undefined : freePiles(island, definition)[0];
                if (island === undefined || pile === undefined) return;
                arrive(island, pile.slotIndex, thread);
                setRequested((all) =>
                  new Map(all).set(thread.key, {
                    area: definition.archipelago.newAgents.area,
                    slotIndex: pile.slotIndex,
                  }),
                );
              }}
            />
          </div>
        </div>
      ) : null}
      <NewAgentProjectPicker
        open={pickingProject && pickableIslands.length !== 1}
        islands={pickableIslands.map((island) => ({
          key: island.key,
          title: projectTitles.get(island.key) ?? "Project",
          color: islandPlate(island.key, islandPrefs[island.key]),
          freePiles: freePiles(island, definition).length,
        }))}
        // The agent in focus (its bubble, else its open chat) picks its own island first.
        defaultKey={
          islands.find((island) =>
            island.characters.some((c) => c.facts.key === (bubble?.facts.key ?? chatKey)),
          )?.key ?? null
        }
        onPick={startOnIsland}
        onClose={() => setPickingProject(false)}
      />
      <IslandRunScriptDialog
        agentRef={scriptAgent}
        onClose={() => setScriptAgent(null)}
        onRun={(ref) => {
          setBubbleKey(null);
          switchChat({ key: scopedThreadKey(ref), ref });
        }}
      />
      {restoringOn !== null ? (
        <RestoreArchivedDialog
          title={projectTitles.get(restoringOn) ?? "this island"}
          project={projectRecords.get(restoringOn) ?? null}
          color={islandPlate(restoringOn, islandPrefs[restoringOn])}
          projectRefs={projectMembers.get(restoringOn) ?? []}
          island={islands.find((island) => island.key === restoringOn)}
          onMainland={mainland.has(restoringOn)}
          onClose={() => setRestoringOn(null)}
        />
      ) : null}
      {prefsOn !== null ? (
        <IslandPrefsDialog
          islandKey={prefsOn}
          title={projectTitles.get(prefsOn) ?? "Project"}
          onMainland={mainland.has(prefsOn)}
          checkouts={projectCheckouts.get(prefsOn) ?? []}
          onClose={() => setPrefsOn(null)}
        />
      ) : null}
      {listOn !== null ? (
        <IslandBranchesPopover
          point={listOn.point}
          targets={signStats.get(listOn.key)?.targets ?? []}
          staleDays={islandStaleDays(islandPrefs[listOn.key])}
          onOpenSurfaces={(worktree) => void openWorktreeSurfaces(listOn.key, worktree)}
          hatOf={(path) =>
            worktreeHat(
              islands.find((island) => island.key === listOn.key),
              path,
            )
          }
          onClose={() => setListOn(null)}
        />
      ) : null}
      {pullRequestsOn !== null ? (
        <IslandPullRequestsPopover
          point={pullRequestsOn.point}
          entries={signStats.get(pullRequestsOn.key)?.openPullRequests ?? []}
          viewers={signStats.get(pullRequestsOn.key)?.viewers ?? {}}
          localBranches={signStats.get(pullRequestsOn.key)?.localBranches ?? new Set()}
          loading={signStats.get(pullRequestsOn.key)?.pullRequestsLoading ?? false}
          agents={pullRequestAgents}
          hatOf={(path) =>
            worktreeHat(
              islands.find((island) => island.key === pullRequestsOn.key),
              path,
            )
          }
          onSelect={openIslandPullRequest}
          onClose={() => setPullRequestsOn(null)}
        />
      ) : null}
      {subagentsOn !== null && collapsed.subagentsOf.has(subagentsOn.parentKey) ? (
        <SubagentsPopover
          point={subagentsOn.point}
          subagents={collapsed.subagentsOf.get(subagentsOn.parentKey) ?? []}
          activeKey={chatKey}
          onSelect={openThreadChat}
          onClose={() => setSubagentsOn(null)}
        />
      ) : null}
      {pullRequestShown !== null ? (
        <IslandPullRequestDialog
          environmentId={pullRequestShown.environmentId}
          reference={{
            projectId: pullRequestShown.projectId,
            host: pullRequestShown.host,
            repository: pullRequestShown.repository,
            number: pullRequestShown.number,
          }}
          listEntry={
            [...signStats.values()]
              .flatMap((stats) => stats.openPullRequests)
              .find(
                (entry) =>
                  entry.host === pullRequestShown.host &&
                  entry.repository === pullRequestShown.repository &&
                  entry.number === pullRequestShown.number,
              ) ?? null
          }
          onClose={() => setPullRequestShown(null)}
        />
      ) : null}
      {importOpen && importEnvironmentIds.length > 0 ? (
        <Suspense fallback={null}>
          <ImportHistoryDialog
            environmentIds={importEnvironmentIds}
            onClose={() => setImportOpen(false)}
          />
        </Suspense>
      ) : null}
      {toolbar !== null
        ? createPortal(
            <>
              <AddProjectButton addProject={addProject} onImport={() => setImportOpen(true)} />
              <IslandsMenu
                projects={projectOrder.map((key) => ({
                  key,
                  title: projectTitles.get(key) ?? "Project",
                  color: islandPlate(key, islandPrefs[key]),
                  // The mainland is not a project you added, so it can only be hidden.
                  removable:
                    !mainland.has(key) && canOperateIsland(projectCheckouts.get(key) ?? []),
                  // The mainland is a folder, not a project to archive.
                  organizable:
                    !mainland.has(key) &&
                    canOperateIsland(projectCheckouts.get(key) ?? []) &&
                    canOrganizeProjectGroup(projectCheckouts.get(key) ?? []),
                  archived: projectArchived.get(key) === true,
                }))}
                onArchive={(key, archived) => void archiveIsland(key, archived)}
                onRemove={(key) =>
                  void removeIsland(
                    projectCheckouts.get(key) ?? [],
                    projectTitles.get(key) ?? "Project",
                  )
                }
              />
            </>,
            toolbar,
          )
        : null}
      {managerTagKey !== null && hoveredIsland !== null ? (
        // Positioned by FollowTracker with the other tags, above his head.
        <div
          key={managerTagKey}
          ref={(tag) => {
            if (tag === null) tagRefs.current.delete(managerTagKey);
            else tagRefs.current.set(managerTagKey, tag);
          }}
          className="pointer-events-none absolute top-0 left-0 z-10"
        >
          <button
            type="button"
            onWheel={forwardWheel}
            onClick={() => toggleManager(hoveredIsland)}
            className="-translate-x-1/2 -translate-y-full pointer-events-auto flex cursor-pointer items-center rounded bg-popover/80 px-1.5 py-0.5 text-3xs leading-tight text-popover-foreground/90 shadow-sm"
          >
            Manager
          </button>
        </div>
      ) : null}
      {tagged.map((character) => {
        const focused = character.facts.key === hoveredKey;
        const chatting = character.facts.key === chatKey;
        return (
          // Positioned by FollowTracker on drawn frames, above the character's head.
          <div
            key={character.facts.key}
            ref={(tag) => {
              if (tag === null) tagRefs.current.delete(character.facts.key);
              else tagRefs.current.set(character.facts.key, tag);
            }}
            className={cn(
              "pointer-events-none absolute top-0 left-0",
              focused || chatting ? "z-20" : "z-10",
            )}
          >
            {/* Clicks, hovers and right-clicks on the tag act as they would on the character. */}
            <CharacterTag
              facts={character.facts}
              focused={focused}
              chatting={chatting}
              onPointerEnter={() => setHoveredKey(character.facts.key)}
              onPointerLeave={() =>
                setHoveredKey((current) => (current === character.facts.key ? null : current))
              }
              onWheel={forwardWheel}
              onClick={(event) => {
                if (event.altKey) openChat(character);
                else if (event.metaKey || event.ctrlKey) togglePicked(character);
                else selectCharacter(character, { x: event.clientX, y: event.clientY });
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                void showMenu(character, { x: event.clientX, y: event.clientY });
              }}
            />
          </div>
        );
      })}
    </div>
  );
}

/** A resting agent's tag also says how long ago it last replied, kept current while shown. */
function CharacterTag(props: {
  readonly facts: CharacterFacts;
  readonly focused: boolean;
  /** Its chat is open: bigger, and solid, so it is easy to find. */
  readonly chatting: boolean;
  readonly onPointerEnter: () => void;
  readonly onPointerLeave: () => void;
  readonly onWheel: (event: React.WheelEvent) => void;
  readonly onClick: (event: React.MouseEvent) => void;
  readonly onContextMenu: (event: React.MouseEvent) => void;
}) {
  const { facts, focused, chatting, ...handlers } = props;
  // The count stands for several subagents, so it does not age like one reply.
  const crowd = facts.subagentCount > 1;
  const resting = isResting(facts) && !crowd;
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!resting) return;
    const id = setInterval(() => setNowMs(Date.now()), 1_000);
    return () => clearInterval(id);
  }, [resting]);
  const elapsed = resting ? formatElapsedDurationLabel(facts.lastReplyAt, nowMs) : "";
  const elapsedMs = nowMs - Date.parse(facts.lastReplyAt);
  return (
    <button
      type="button"
      {...handlers}
      className={cn(
        "-translate-x-1/2 -translate-y-full pointer-events-auto flex cursor-pointer items-stretch overflow-hidden rounded border border-popover leading-tight shadow-sm",
        !chatting && "max-w-36 text-3xs",
        chatting && "max-w-56 rounded-md text-sm font-medium shadow-md",
        focused || chatting
          ? "bg-popover text-popover-foreground"
          : "bg-popover/80 text-popover-foreground/90",
      )}
    >
      <span
        className={cn(
          "flex min-w-0 items-center",
          chatting ? "gap-1.5 px-2.5 py-1" : "gap-1 px-1.5 py-0.5",
        )}
      >
        {facts.backgroundTask ? (
          <SquareTerminalIcon
            aria-label="Running a background command"
            className={cn("shrink-0 opacity-70", chatting ? "size-3.5" : "size-2.5")}
          />
        ) : null}
        <span
          className={cn("truncate", crowd && "font-semibold tabular-nums")}
          aria-label={crowd ? `${facts.subagentCount} subagents` : undefined}
        >
          {crowd ? `×${facts.subagentCount}` : facts.title || "Untitled thread"}
        </span>
      </span>
      {elapsed !== "" ? (
        // Red for a reply in the last 5 minutes, amber within the hour, green within 12 hours, gray after.
        <span
          className={cn(
            "flex shrink-0 items-center font-semibold tabular-nums text-white",
            chatting ? "px-1.5" : "px-1",
            elapsedMs <= 5 * 60_000 && "bg-error",
            elapsedMs > 5 * 60_000 && elapsedMs <= 60 * 60_000 && "bg-warning",
            elapsedMs > 60 * 60_000 && elapsedMs <= 12 * 60 * 60_000 && "bg-success",
            elapsedMs > 12 * 60 * 60_000 && "bg-muted-foreground",
          )}
        >
          {elapsed === "just now" ? "now" : elapsed}
        </span>
      ) : null}
    </button>
  );
}

/** Whether a pointer event on an island also went through a character's hitbox or balloon. */
function hitsCharacter(event: ThreeEvent<MouseEvent>): boolean {
  return event.intersections.some(
    (hit) => hit.object.name === HITBOX_NAME || hit.object.name === BALLOON_NAME,
  );
}

const FOLLOW_HEIGHT = 1.6;
/** An island sign's colours, for UI naming the island. */
function signPlate(background: string) {
  return { background, text: signTextColor(background) };
}
/**
 * What the bubbles' selects, comboboxes, menus, popovers and dialogs portal out of them. A press
 * there is not outside the bubble. Modal menus (the reasoning picker) also cover the page with an
 * inert backdrop, so a press anywhere while one is open only closes the menu.
 */
const PORTALED_LAYERS = [
  '[data-slot="select-positioner"]',
  '[data-slot="combobox-positioner"]',
  '[data-slot="menu-positioner"]',
  '[data-slot="popover-positioner"]',
  '[data-slot="dialog-viewport"]',
  '[data-slot="dialog-backdrop"]',
  // The DOM context menu links and paths open, which appends itself to the body.
  "[data-context-menu]",
  // The Cite button beside text selected in a bubble.
  "[data-selection-toolbar]",
  "[data-base-ui-inert]",
].join(", ");
/** How long the manager holds up his megaphone after you send a message. */
const MANAGER_CALL_MS = 3000;
/** The manager wears no hat. */
const NO_HATS: ReadonlySet<string> = new Set();
const NO_KEYS: ReadonlySet<string> = new Set();
/** How long a just-added project's island ripples. */
const FRESH_RIPPLE_MS = 2000;
/** How long an island ripples after one of its agents finishes and goes to rest. */
const FINISH_RIPPLE_MS = 5000;
/** How recently a project must have been created for its island to count as just added. */
const FRESH_PROJECT_MS = 60_000;
/** Extra height over a hatted head: the tallest hats rise about this far. */
const HAT_LIFT = 0.35;
/** How long the island menu can snooze an idle alarm for. */
/** How far the world's menus open from the pointer, down and right, so they don't sit under it. */
const MENU_OFFSET = 8;

function awayFromPointer(point: { readonly x: number; readonly y: number }) {
  return { x: point.x + MENU_OFFSET, y: point.y + MENU_OFFSET };
}

/** When an island's agents last replied; an idle island's idleness counts from it. */
function latestReplyMs(facts: ReadonlyArray<CharacterFacts>): number {
  return Math.max(...facts.map((fact) => Date.parse(fact.lastReplyAt)));
}

const IDLE_SNOOZE_OPTIONS = [
  { minutes: 15, label: "For 15 minutes" },
  { minutes: 60, label: "For 1 hour" },
  { minutes: 4 * 60, label: "For 4 hours" },
  { minutes: 24 * 60, label: "For 1 day" },
] as const;
/** Room between a balloon's top and the overlay above it. */
const BALLOON_CLEARANCE_PX = 4;
/** How long a bubble takes to glide to a new spot, as a walk starts or ends or it changes sides. */
const GLIDE_MS = 320;
/** How long an open bubble stays put as its character sets off, so a reply just sent reads first. */
const WALK_HOLD_MS = 1000;
const SPOT_MIN_SPACING_PX = 34;
/** How far above an island's base its lawn's new-agent button floats when zoomed out. */
const NEW_AGENT_CENTER_HEIGHT = 1;
/** How far above an island's base its idle alarm popover floats. */
const IDLE_ALARM_HEIGHT = 1;
/** Half a character's width, in its own units, for the outline an overlay keeps clear of. */
const CHARACTER_HALF_WIDTH = 0.35;
// Reused on every frame; trackers only touch them inside their frame callback.
const followPoint = new Vector3();
const balloonPoint = new Vector3();
const outlinePoint = new Vector3();
const cameraRight = new Vector3();

/** A walk a followed character is on: its path as the character holds it, and in the world. */
interface TrackedWalk {
  readonly path: ReadonlyArray<Vec3>;
  /** The feet and the head at every point of the path. */
  readonly world: ReadonlyArray<Vector3>;
}

/**
 * A followed character's screen point, and with `outline`, the box an overlay keeps clear of and
 * the walk it is on.
 */
type FollowPoint = ScreenPoint & {
  readonly avoid?: ScreenRect;
  readonly walk?: TrackedWalk;
};

/**
 * Reports where characters are on screen, just above their heads (or their
 * balloon, when they hold one), so DOM overlays (the reply bubble, name tags)
 * can follow them. Runs only on drawn
 * frames, so a still scene costs nothing; a pan, zoom or walk moves them along.
 */
function FollowTracker(props: {
  readonly roots: React.RefObject<Map<string, Object3D>>;
  readonly keys: ReadonlyArray<string>;
  /** Characters wearing a hat, followed from higher up. */
  readonly hatted: ReadonlySet<string>;
  /**
   * Also report each character's outline, for an overlay to sit beside rather than over it.
   * While it walks, the outline takes in its whole path, from its copy to where it ends, so the
   * overlay stays put and clear of the walk instead of chasing the walker.
   */
  readonly outline?: boolean;
  /** Called once per drawn frame with every followed character's screen point. */
  readonly onMove: (points: ReadonlyArray<FollowPoint>) => void;
}) {
  const { roots, keys, hatted, outline = false, onMove } = props;
  const invalidate = useThree((state) => state.invalidate);
  // Each walking character's walk, measured in the world once per path.
  const walks = useRef(new Map<string, TrackedWalk>());
  const signature = keys.join("\u0000");
  useEffect(() => {
    if (signature !== "") invalidate();
  }, [signature, invalidate]);
  useFrame((state) => {
    for (const key of walks.current.keys()) if (!keys.includes(key)) walks.current.delete(key);
    if (keys.length === 0) return;
    const { camera, size } = state;
    const toScreenX = (point: Vector3) => ((point.x + 1) / 2) * size.width;
    const toScreenY = (point: Vector3) => ((1 - point.y) / 2) * size.height;
    const points: FollowPoint[] = [];
    for (const key of keys) {
      const root = roots.current.get(key);
      if (root === undefined) continue;
      const lift = (FOLLOW_HEIGHT + (hatted.has(key) ? HAT_LIFT : 0)) * root.scale.y;
      root.getWorldPosition(followPoint);
      followPoint.y += lift;
      followPoint.project(camera);
      let y = toScreenY(followPoint);
      const x = toScreenX(followPoint);
      const path = outline
        ? (root.userData[WALK_PATH] as ReadonlyArray<Vec3> | undefined)
        : undefined;
      const balloon = path !== undefined ? undefined : root.getObjectByName(BALLOON_NAME);
      if (balloon !== undefined) {
        balloon.getWorldPosition(balloonPoint).project(camera);
        const top = toScreenY(balloonPoint) - BALLOON_PX / 2;
        y = Math.min(y, top - BALLOON_CLEARANCE_PX);
      }
      if (!outline) {
        points.push({ key, x, y });
        continue;
      }
      // Feet and head of every point the outline takes in, in the world.
      const feetAndHead = (feet: Vector3) => [feet.clone(), feet.clone().setY(feet.y + lift)];
      let walk = walks.current.get(key);
      if (path === undefined) {
        walks.current.delete(key);
        walk = undefined;
      } else if (walk?.path !== path) {
        const world = path.flatMap((feet) =>
          feetAndHead(root.parent!.localToWorld(outlinePoint.set(...feet))),
        );
        walk = { path, world };
        walks.current.set(key, walk);
      }
      let corners = walk?.world;
      if (corners === undefined) {
        root.getWorldPosition(outlinePoint);
        const half = CHARACTER_HALF_WIDTH * root.scale.x;
        cameraRight.set(1, 0, 0).applyQuaternion(camera.quaternion).multiplyScalar(half);
        corners = [
          ...feetAndHead(outlinePoint.clone().add(cameraRight)),
          ...feetAndHead(outlinePoint.clone().sub(cameraRight)),
        ];
      }
      let avoid = { left: Infinity, top: y, right: -Infinity, bottom: -Infinity };
      for (const corner of corners) {
        outlinePoint.copy(corner).project(camera);
        const cornerX = toScreenX(outlinePoint);
        const cornerY = toScreenY(outlinePoint);
        avoid = {
          left: Math.min(avoid.left, cornerX),
          top: Math.min(avoid.top, cornerY),
          right: Math.max(avoid.right, cornerX),
          bottom: Math.max(avoid.bottom, cornerY),
        };
      }
      points.push({ key, x, y, avoid, ...(walk && { walk }) });
    }
    onMove(points);
  });
  return null;
}

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Like FollowTracker, for fixed points in the world (e.g. empty rock piles). */
function PointTracker(props: {
  readonly points: ReadonlyArray<{ readonly key: string; readonly position: Vec3 }>;
  readonly onMove: (points: ReadonlyArray<ScreenPoint>) => void;
}) {
  const { points, onMove } = props;
  const invalidate = useThree((state) => state.invalidate);
  const signature = points.map((point) => point.key).join("\u0000");
  useEffect(() => {
    if (signature !== "") invalidate();
  }, [signature, invalidate]);
  useFrame((state) => {
    if (points.length === 0) return;
    onMove(
      points.map((point) => {
        followPoint.set(...point.position).project(state.camera);
        return {
          key: point.key,
          x: ((followPoint.x + 1) / 2) * state.size.width,
          y: ((1 - followPoint.y) / 2) * state.size.height,
        };
      }),
    );
  });
  return null;
}

// Covers the shore and the raft just offshore.
const ISLAND_HOVER_MARGIN = 3.5;
const seaLevel = new Plane(new Vector3(0, 1, 0), 0);

/**
 * Aims `raycaster` through `pointer` (in normalized device coordinates) from
 * the camera's near plane. three starts an orthographic ray in the camera's
 * own plane, but this camera draws from far behind it (a negative near), so
 * zoomed out, everything far enough down the screen would sit behind the ray
 * and could not be hovered or clicked.
 */
function castFromNearPlane(raycaster: Raycaster, pointer: Vector2, camera: Camera): void {
  raycaster.setFromCamera(pointer, camera);
  raycaster.ray.origin.set(pointer.x, pointer.y, -1).unproject(camera);
}

/** The canvas's pointer events, with their rays cast from the near plane too. */
function nearPlaneEvents(store: Parameters<typeof events>[0]): ReturnType<typeof events> {
  const manager = events(store);
  return {
    ...manager,
    compute: (event, state, previous) => {
      manager.compute?.(event, state, previous);
      castFromNearPlane(state.raycaster, state.pointer, state.camera);
    },
  };
}

/** An island's middle in world space and how far its ground reaches from it. */
interface IslandSpot {
  readonly key: string;
  readonly x: number;
  readonly z: number;
  readonly shoreRadius: number;
}

/** Whether a point at sea level is on the island or the water just off it. */
function isOverIsland(point: { readonly x: number; readonly z: number }, island: IslandSpot) {
  return (
    Math.hypot(point.x - island.x, point.z - island.z) <= island.shoreRadius + ISLAND_HOVER_MARGIN
  );
}

/** Reports which island the pointer is over, by where it meets sea level. */
function IslandHoverTracker(props: {
  /** Listened on instead of the canvas, so overlays on top keep the island hovered. */
  readonly target: React.RefObject<HTMLElement | null>;
  readonly islands: ReadonlyArray<IslandSpot>;
  readonly onChange: (key: string | null) => void;
}) {
  const { target, islands, onChange } = props;
  const camera = useThree((state) => state.camera);
  useEffect(() => {
    const element = target.current;
    if (element === null) return;
    let current: string | null = null;
    const raycaster = new Raycaster();
    const pointer = new Vector2();
    const hit = new Vector3();
    const report = (key: string | null) => {
      if (key === current) return;
      current = key;
      onChange(key);
    };
    const onMove = (event: PointerEvent) => {
      const rect = element.getBoundingClientRect();
      pointer.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      );
      castFromNearPlane(raycaster, pointer, camera);
      if (raycaster.ray.intersectPlane(seaLevel, hit) === null) {
        report(null);
        return;
      }
      report(islands.find((island) => isOverIsland(hit, island))?.key ?? null);
    };
    const onLeave = () => report(null);
    element.addEventListener("pointermove", onMove);
    element.addEventListener("pointerleave", onLeave);
    return () => {
      element.removeEventListener("pointermove", onMove);
      element.removeEventListener("pointerleave", onLeave);
    };
  }, [target, camera, islands, onChange]);
  return null;
}

interface Bounds {
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
  /** How far the island's shallows reach past its ground, so framing takes them in. */
  readonly reach: number;
}

const CAMERA_OFFSET = new Vector3(18, 20, 18);
const PANEL_CLOSE_SPACE = 48;

/** How much of the canvas the chat panel hides on the right, and the bars at the top and bottom. */
function coveredOf(
  canvas: DOMRect,
  panel: HTMLElement | null,
  bars: { readonly top: HTMLElement | null; readonly bottom: HTMLElement | null },
): Covered {
  const topRect = bars.top?.getBoundingClientRect();
  const bottomRect = bars.bottom?.getBoundingClientRect();
  return {
    top: topRect ? Math.max(0, topRect.bottom - canvas.top) : 0,
    right: panelCover(canvas, panel),
    // An empty bar takes no room.
    bottom: bottomRect && bottomRect.height > 0 ? Math.max(0, canvas.bottom - bottomRect.top) : 0,
  };
}

/**
 * How much of the canvas the panel hides where it rests once its slide ends. Layout ignores the
 * slide's translate, so the map and bubbles measure the room it leaves from the moment it opens
 * or closes, not partway through. A panel closing (inert) or hidden takes no room.
 */
function panelCover(canvas: DOMRect, panel: HTMLElement | null): number {
  if (panel === null || panel.inert || panel.offsetWidth === 0) return 0;
  const parent = panel.offsetParent;
  if (parent === null) return 0;
  const left = parent.getBoundingClientRect().left + parent.clientLeft + panel.offsetLeft;
  // The panel's close button sits just outside it, on the left.
  return Math.max(0, canvas.right - (left - PANEL_CLOSE_SPACE));
}

/** The canvas's size, and how much of it the panel and the bars hide. */
interface VisibleArea {
  readonly width: number;
  readonly height: number;
  readonly covered: Covered;
}

/** The new-agent bubble's tracked point. */
const NEW_AGENT_KEY = "new-agent";
/** Room kept between a bubble and the edges of the visible canvas. */
const BUBBLE_EDGE_PX = 8;
/** The bubble's own wrapper floats it this far above the spot it is placed at (its 0.75rem). */
const BUBBLE_GAP_PX = 12;
/** Room kept between a bubble and the character it is placed beside. */
const CHARACTER_GAP_PX = 24;

/**
 * Places a bubble beside the outline its tracker reports (see `placeBeside`), on the side with
 * the most room. Without an outline, or with no side that fits, it goes over its tracked point,
 * shifted as little as it takes to stay in the part of the canvas the panel and the bars leave
 * visible. Returns the tracker's `onMove`. The bubble's wrapper (`anchor`'s first child) centres
 * it above the point; a change in its size draws no frame, so that places it again too. `subject`
 * is the key of the point it is open over, null while it is closed.
 *
 * While its character walks, the bubble keeps one side of the whole path, picked as the walk
 * starts, and `onWalk` is told it then and on each re-route, to make room there. An open bubble
 * waits `WALK_HOLD_MS` where it is before moving for the walk, as one usually follows a message
 * just sent from it or the chat. It picks again once the walk ends. A walk starting lets go of a bubble dragged or resized by hand. Moving to a
 * new spot all at once (a walk starting, re-routing or ending, or a change of side), it glides.
 *
 * Given `makeRoom`, a bubble that opens, or grows, pushed down over its character by the top edge
 * slides the map down to make room above it, and closing it gives the room back; a pan or zoom by
 * hand leaves the map alone.
 */
function useBubblePlacement(
  anchor: React.RefObject<HTMLDivElement | null>,
  visibleArea: () => VisibleArea | null,
  subject: string | null,
  makeRoom?: React.RefObject<MakeRoom | null>,
  onWalk?: (points: ReadonlyArray<Vector3>, side: BubbleSide) => void,
): (points: ReadonlyArray<FollowPoint>) => void {
  const owner = useId();
  const last = useRef<FollowPoint | null>(null);
  // The side the bubble sits on, kept while it fits so the bubble does not hop as the map moves.
  const side = useRef<{ readonly key: string; readonly side: BubbleSide } | null>(null);
  // The walk its character is on, and the side the bubble keeps for all of it.
  const walk = useRef<{
    readonly key: string;
    readonly path: ReadonlyArray<Vec3>;
    readonly side: BubbleSide;
  } | null>(null);
  // Where the bubble was last put, and what is left of a glide easing it to a new spot.
  const shown = useRef<{ readonly key: string; left: number; top: number } | null>(null);
  const glide = useRef<{ readonly dx: number; readonly dy: number; readonly at: number } | null>(
    null,
  );
  const glideFrame = useRef<number | null>(null);
  // The walk an open bubble waits out before moving for it, and the timer that ends the wait.
  const hold = useRef<{ readonly key: string; readonly until: number } | null>(null);
  const holdTimer = useRef<number | null>(null);
  const clearCharacter = useRef(false);
  // The size placement works from. A bubble resized by hand keeps the size it had before, so it
  // stays put while it grows and shrinks, until it opens again.
  const size = useRef<{ width: number; height: number } | null>(null);
  const byHand = `[${BUBBLE_MOVED_ATTRIBUTE}], [${BUBBLE_RESIZED_ATTRIBUTE}]`;
  const resizedByHand = (bubble: Element) =>
    bubble.querySelector(`[${BUBBLE_RESIZED_ATTRIBUTE}]`) !== null;
  const place = () => {
    const element = anchor.current;
    const bubble = element?.firstElementChild as HTMLElement | null | undefined;
    const point = last.current;
    const area = visibleArea();
    if (element == null || bubble == null || point === null || area === null) return;
    const { covered } = area;
    const inside = {
      left: BUBBLE_EDGE_PX,
      top: covered.top + BUBBLE_EDGE_PX,
      right: area.width - covered.right - BUBBLE_EDGE_PX,
      bottom: area.height - covered.bottom - BUBBLE_EDGE_PX,
    };
    // A walk setting off under the open bubble: it stays where it is for a moment first.
    if (point.walk === undefined || point.key !== subject) hold.current = null;
    else if (walk.current?.key !== point.key && shown.current?.key === point.key) {
      const now = performance.now();
      if (hold.current?.key !== point.key) {
        hold.current = { key: point.key, until: now + WALK_HOLD_MS };
      }
      if (now < hold.current.until) {
        // The map may be still, drawing no frames to place it by.
        holdTimer.current ??= window.setTimeout(() => {
          holdTimer.current = null;
          place();
        }, hold.current.until - now);
        return;
      }
    }
    // The outline moving all at once, the bubble glides to its new spot.
    let jump = false;
    if (point.walk === undefined || point.avoid === undefined) {
      if (walk.current !== null) {
        walk.current = null;
        side.current = null;
        jump = true;
      }
    } else if (walk.current?.key !== point.key || walk.current.path !== point.walk.path) {
      // A re-route keeps the side; a new walk takes the one with the most room beside its path.
      const kept =
        walk.current?.key === point.key
          ? walk.current.side
          : roomiestSide({
              avoid: point.avoid,
              size: { width: bubble.offsetWidth, height: bubble.offsetHeight },
              area: inside,
              gap: CHARACTER_GAP_PX,
            });
      walk.current = { key: point.key, path: point.walk.path, side: kept };
      jump = true;
      if (point.key === subject) {
        onWalk?.(point.walk.world, kept);
        letGo(bubble);
      }
    }
    // Dragged by hand: it stays where it was dropped until it opens again or its character walks.
    if (bubble.querySelector(`[${BUBBLE_MOVED_ATTRIBUTE}]`) !== null) return;
    if (size.current === null || !resizedByHand(bubble)) {
      size.current = { width: bubble.offsetWidth, height: bubble.offsetHeight };
    }
    const { width, height } = size.current;
    const put = (left: number, top: number) => {
      const from = shown.current;
      const now = performance.now();
      if (from?.key !== point.key) glide.current = null;
      else if (jump && !reducedMotion()) {
        glide.current = { dx: from.left - left, dy: from.top - top, at: now };
      }
      let x = left;
      let y = top;
      if (glide.current !== null) {
        const t = Math.min(1, (now - glide.current.at) / GLIDE_MS);
        const rest = (1 - t) ** 3;
        x += glide.current.dx * rest;
        y += glide.current.dy * rest;
        if (t === 1) glide.current = null;
        // The map may be still, drawing no frames to place it by.
        else {
          glideFrame.current ??= requestAnimationFrame(() => {
            glideFrame.current = null;
            place();
          });
        }
      }
      shown.current = { key: point.key, left: x, top: y };
      element.style.transform = `translate(${x + width / 2}px, ${y + height + BUBBLE_GAP_PX}px)`;
    };
    if (point.avoid !== undefined) {
      const beside = { avoid: point.avoid, size: { width, height }, area: inside };
      if (walk.current !== null) {
        const spot = placeOn(walk.current.side, { ...beside, gap: CHARACTER_GAP_PX });
        put(spot.left, spot.top);
        return;
      }
      const previous = side.current?.key === point.key ? side.current.side : null;
      const placed = placeBeside({ ...beside, gap: CHARACTER_GAP_PX, previous });
      if (placed !== null) {
        if (previous !== placed.side) jump = true;
        side.current = { key: point.key, side: placed.side };
        put(placed.left, placed.top);
        if (point.key === subject) clearCharacter.current = false;
        return;
      }
    }
    if (side.current !== null) jump = true;
    side.current = null;
    const clamp = (value: number, low: number, high: number) =>
      Math.min(Math.max(value, low), Math.max(low, high));
    const left = clamp(point.x - width / 2, inside.left, inside.right - width);
    const above = point.y - height - CHARACTER_GAP_PX;
    const top = clamp(above, inside.top, inside.bottom - height);
    put(left, top);
    // Switching subjects, the tracker reports the old point until the next frame.
    if (!clearCharacter.current || point.key !== subject) return;
    clearCharacter.current = false;
    // Only as far as the character stays in view, for a bubble taller than the canvas.
    const shift = Math.min(
      top - above,
      area.height - covered.bottom - KEEP_IN_VIEW_MARGIN - point.y,
    );
    if (shift >= 1) makeRoom?.current?.push(owner, shift);
  };
  // Let go of a bubble dragged or resized by hand, gliding on from where it was dropped.
  // `onWalk` resets the frame's own record of it; this keeps the frame between the two in place.
  const letGo = (bubble: HTMLElement) => {
    const dropped = bubble.querySelector<HTMLElement>(`[${BUBBLE_MOVED_ATTRIBUTE}]`);
    if (dropped !== null && shown.current !== null) {
      const before = dropped.getBoundingClientRect();
      dropped.style.translate = "";
      const after = dropped.getBoundingClientRect();
      shown.current.left += before.left - after.left;
      shown.current.top += before.top - after.top;
    }
    for (const element of bubble.querySelectorAll(byHand)) {
      element.removeAttribute(BUBBLE_MOVED_ATTRIBUTE);
      element.removeAttribute(BUBBLE_RESIZED_ATTRIBUTE);
    }
  };
  const placeOnResize = useEffectEvent(() => {
    const bubble = anchor.current?.firstElementChild;
    if (bubble != null && resizedByHand(bubble)) return;
    clearCharacter.current = true;
    place();
  });
  useEffect(() => {
    const bubble = anchor.current?.firstElementChild;
    if (subject === null || bubble == null) return;
    // Observing reports the size at once, which places the bubble as it opens.
    return observeResize(bubble, () => placeOnResize());
  }, [anchor, subject]);
  // Switching subjects keeps the room; only closing gives it back, and opens afresh next time.
  useEffect(() => {
    if (subject !== null) return;
    makeRoom?.current?.release(owner);
    side.current = null;
    walk.current = null;
    shown.current = null;
    hold.current = null;
    if (holdTimer.current !== null) window.clearTimeout(holdTimer.current);
    holdTimer.current = null;
  }, [makeRoom, owner, subject]);
  useEffect(
    () => () => {
      if (glideFrame.current !== null) cancelAnimationFrame(glideFrame.current);
      if (holdTimer.current !== null) window.clearTimeout(holdTimer.current);
    },
    [],
  );
  return (points: ReadonlyArray<FollowPoint>) => {
    last.current = points[0] ?? null;
    place();
  };
}

/**
 * Pan and zoom only, like a strategy map. Redraws on change instead of every
 * frame. Frames the whole archipelago once, when the first islands appear;
 * after that the camera stays where the user puts it, never zoomed out past
 * what shows every island.
 */
function WorldControls({
  bounds,
  islands,
  panel,
  bars,
  focusKey,
  roots,
  signs,
  zoomTo,
  holdViewOnClose,
  keepInView,
  showBeside,
  makeRoom,
  reveal,
  layout,
}: {
  /** Each island's ground, in the same order as `islands`. */
  readonly bounds: ReadonlyArray<Bounds> | null;
  readonly islands: ReadonlyArray<IslandSpot>;
  readonly panel: () => HTMLElement | null;
  readonly bars: () => { readonly top: HTMLElement | null; readonly bottom: HTMLElement | null };
  /** The character whose chat is open: slid into view beside the panel. */
  readonly focusKey: string | null;
  readonly roots: React.RefObject<Map<string, Object3D>>;
  /** Each island's sign, by island key. */
  readonly signs: React.RefObject<Map<string, Object3D>>;
  /** An island to frame, from its menu; a new object frames it again. */
  readonly zoomTo: { readonly key: string } | null;
  /** Set here: makes closing the open chat leave the map where it is, instead of going back. */
  readonly holdViewOnClose: React.RefObject<(() => void) | null>;
  /** Set here: moves the map as little as it takes to show every point, if any is hidden. */
  readonly keepInView: React.RefObject<((points: ReadonlyArray<Vector3>) => void) | null>;
  /** Set here: like `keepInView`, also leaving room on one side of the points for a bubble. */
  readonly showBeside: React.RefObject<ShowBeside | null>;
  /** Set here: slides the map down to make room above a bubble, and back when it closes. */
  readonly makeRoom: React.RefObject<MakeRoom | null>;
  /** A spot that must show with room above it for the new-agent bubble; a new object checks again. */
  readonly reveal: { readonly islandKey: string; readonly position: Vec3 } | null;
  /**
   * Which islands show and how they line up; a new object, on rearranging, adding, showing or
   * hiding, frames them all once they have stopped moving, `settleMs` later.
   */
  readonly layout: { readonly settleMs: number };
}) {
  // The canvas is orthographic.
  const camera = useThree((state) => state.camera) as OrthographicCamera;
  const element = useThree((state) => state.gl.domElement);
  const invalidate = useThree((state) => state.invalidate);
  const size = useThree((state) => state.size);
  const controlsRef = useRef<MapControls | null>(null);
  // Camera moves the app makes glide; grabbing the map stops them.
  const flight = useRef<{
    readonly from: View;
    readonly to: View;
    readonly startedAt: number;
  } | null>(null);
  const gesturing = useRef(false);
  const fitted = useRef(false);
  // Cancels the wait for a newly focused chat's panel to settle; set while that wait runs.
  const waitForPanel = useRef<(() => void) | null>(null);
  // Pixels each open bubble slid the map down while on the zoom floor; framing every island
  // keeps that room, so the floor's own recentring does not cover the character again.
  const floorRoom = useRef(new Map<string, number>());
  const covered = useCallback(
    (): Covered => coveredOf(element.getBoundingClientRect(), panel(), bars()),
    [element, panel, bars],
  );
  /** The corners of these islands' signs, which stand above and past their ground. */
  const signsOf = useCallback(
    (keys: ReadonlyArray<string>) =>
      keys.flatMap((key) => {
        const sign = signs.current.get(key);
        return sign === undefined ? [] : signCorners(sign);
      }),
    [signs],
  );
  /**
   * The view that frames the island with `key` in the visible canvas, or every
   * island without one. Framing them all also sets the zoom floor.
   */
  const frame = useCallback(
    (key?: string): View | null => {
      const controls = controlsRef.current;
      if (controls === null || bounds === null || size.width === 0) return null;
      const picked =
        key === undefined ? bounds : bounds.filter((_, index) => islands[index]?.key === key);
      if (picked.length === 0) return null;
      const view = frameView({
        camera,
        maxZoom: controls.maxZoom,
        bounds: picked,
        signs: signsOf(key === undefined ? islands.map((spot) => spot.key) : [key]),
        viewport: size,
        covered: covered(),
        gutter:
          key === undefined
            ? { sides: FRAME_ALL_GUTTER, right: FRAME_ALL_GUTTER + FRAME_ALL_RIGHT_EXTRA }
            : undefined,
      });
      if (key !== undefined) return view;
      controls.minZoom = view.zoom;
      let room = 0;
      for (const shift of floorRoom.current.values()) room += shift;
      if (room !== 0) view.target.add(targetShift(probeAt(camera, view), 0, room, view.zoom));
      return view;
    },
    [bounds, islands, camera, size, covered, signsOf],
  );
  // A view on or under the zoom floor frames every island instead, centred, whatever moved it.
  const onFloorCentred = useCallback(
    (to: View): View => {
      const all = frame();
      return all !== null && to.zoom <= all.zoom * FLOOR_SLACK ? all : to;
    },
    [frame],
  );
  const jump = useCallback(
    (to: View) => {
      const controls = controlsRef.current;
      if (controls === null) return;
      flight.current = null;
      applyView(camera, controls, onFloorCentred(to));
      invalidate();
    },
    [camera, invalidate, onFloorCentred],
  );
  const fly = useCallback(
    (to: View | null) => {
      const controls = controlsRef.current;
      if (controls === null || to === null) return;
      flight.current = {
        from: currentView(camera, controls),
        to: onFloorCentred(to),
        startedAt: performance.now(),
      };
      invalidate();
    },
    [camera, invalidate, onFloorCentred],
  );

  const onGestureStart = useEffectEvent(() => {
    flight.current = null;
    gesturing.current = true;
    // The panel may have changed the visible canvas, and with it the floor.
    frame();
  });
  // Let go on the zoom floor, the map glides to centre every island.
  const onGestureEnd = useEffectEvent(() => {
    gesturing.current = false;
    const controls = controlsRef.current;
    const all = frame();
    if (controls !== null && all !== null && offFloor(currentView(camera, controls), all)) {
      fly(all);
    }
  });
  useEffect(() => {
    const controls = new MapControls(camera, element);
    controls.enableRotate = false;
    controls.enableDamping = false;
    controls.screenSpacePanning = true;
    // The spot under the pointer stays put while zooming, like a map.
    controls.zoomToCursor = true;
    controls.minZoom = 3;
    controls.maxZoom = 110;
    // A fresh control looks at the origin, which would swing an already panned
    // camera round to it on a remount (hot reload). Keep the spot it looks at
    // and the fixed viewing angle instead.
    const ground = new Ray(camera.position, camera.getWorldDirection(new Vector3())).intersectPlane(
      seaLevel,
      new Vector3(),
    );
    if (ground !== null) {
      controls.target.copy(ground);
      camera.position.copy(ground).add(CAMERA_OFFSET);
    }
    controls.update();
    controlsRef.current = controls;
    // Wrapped: invalidate's argument is a frame count, not the event.
    const redraw = () => invalidate();
    const start = () => onGestureStart();
    const end = () => onGestureEnd();
    controls.addEventListener("change", redraw);
    controls.addEventListener("start", start);
    controls.addEventListener("end", end);
    redraw();
    return () => {
      controls.removeEventListener("change", redraw);
      controls.removeEventListener("start", start);
      controls.removeEventListener("end", end);
      controls.dispose();
      controlsRef.current = null;
    };
  }, [camera, element, invalidate]);

  // Until the islands settle the floor holds still, so the view does not chase them.
  const settling = useRef(false);
  const mountLayout = useRef(layout);
  const frameSettled = useEffectEvent(() => {
    settling.current = false;
    fly(frame());
  });
  useEffect(() => {
    if (layout === mountLayout.current) return;
    settling.current = true;
    const timer = setTimeout(frameSettled, layout.settleMs);
    return () => clearTimeout(timer);
  }, [layout]);
  // Frames every island when they first show; after that, only when the view
  // ends up under the zoom floor, as when the canvas grows, the panel narrows
  // or islands go. Resizing follows at once; the panel opening or closing glides.
  const holdFloor = useEffectEvent((glide = false) => {
    const controls = controlsRef.current;
    if (settling.current && fitted.current) return;
    const all = frame();
    if (controls === null || all === null || gesturing.current) return;
    if (!fitted.current) {
      fitted.current = true;
      jump(all);
      return;
    }
    if (!offFloor(currentView(camera, controls), all)) return;
    const moving = flight.current;
    if (moving === null) (glide ? fly : jump)(all);
    // A glide headed onto the floor off centre, or under it, turns to centre it; one headed in
    // far enough lands fine.
    else if (offFloor(moving.to, all)) fly(all);
  });
  // oxlint-disable-next-line react/exhaustive-effect-dependencies -- New islands or a resized canvas move the floor.
  useEffect(() => holdFloor(), [frame]);
  // Resizing the open panel zooms about what showed beside it, so the same
  // stretch of map stays in view. Opening or closing it, from or to zero, moves nothing, and
  // neither does switching chats: the new chat's panel width is left to `frameFocus`, so the
  // map moves once, after the panel settles.
  const panelWidth = useRef(0);
  const keepShownBesidePanel = useEffectEvent(() => {
    const controls = controlsRef.current;
    const width = panel()?.getBoundingClientRect().width ?? 0;
    const grown = panelWidth.current > 0 && width > 0 ? width - panelWidth.current : 0;
    panelWidth.current = width;
    if (
      controls === null ||
      grown === 0 ||
      gesturing.current ||
      flight.current !== null ||
      waitForPanel.current !== null
    ) {
      return;
    }
    // Measures the floor afresh: the panel's width moves it.
    frame();
    const hidden = covered();
    const visible = Math.max(1, size.width - hidden.right);
    const view = currentView(camera, controls);
    const zoom = Math.min(
      controls.maxZoom,
      Math.max(controls.minZoom, (view.zoom * visible) / (visible + grown)),
    );
    // Zooming keeps the middle of the canvas still; slide what was in the middle
    // of the visible part back onto the middle of what is visible now.
    const scale = zoom / view.zoom;
    const middleX = size.width / 2;
    const middleY = size.height / 2;
    const shownY = (hidden.top + size.height - hidden.bottom) / 2;
    const dx = visible / 2 - (middleX + ((visible + grown) / 2 - middleX) * scale);
    const dy = shownY - (middleY + (shownY - middleY) * scale);
    jump({
      target: view.target.clone().add(targetShift(probeAt(camera, view), dx, dy, zoom)),
      zoom,
    });
  });
  // The panel and bars hide part of the canvas, so their size moves the floor too, and so
  // does the panel opening or closing (turning inert), which happens before its slide.
  useEffect(() => {
    const { top, bottom } = bars();
    const shownPanel = panel();
    const elements = [shownPanel, top, bottom].filter((element) => element !== null);
    const stopResize = observeResize(elements, () => {
      keepShownBesidePanel();
      holdFloor();
    });
    const toggled = new MutationObserver(() => holdFloor(true));
    if (shownPanel !== null) toggled.observe(shownPanel, { attributeFilter: ["inert"] });
    return () => {
      stopResize();
      toggled.disconnect();
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The panel mounts with the first chat.
  }, [panel, bars, focusKey]);

  useFrame((state) => {
    const controls = controlsRef.current;
    const moving = flight.current;
    if (moving === null || controls === null) return;
    const t = Math.min(1, (performance.now() - moving.startedAt) / FLIGHT_MS);
    const ease = t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
    applyView(camera, controls, {
      target: flightTarget.lerpVectors(moving.from.target, moving.to.target, ease),
      // Zoom is a scale: interpolating its log keeps the speed even.
      zoom: moving.from.zoom * (moving.to.zoom / moving.from.zoom) ** ease,
    });
    if (t >= 1) flight.current = null;
    else state.invalidate();
  });

  // Double-click an island to frame it, or the sea to frame them all again.
  const onDoubleClick = useEffectEvent((event: MouseEvent) => {
    const rect = element.getBoundingClientRect();
    const raycaster = new Raycaster();
    const pointer = new Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    castFromNearPlane(raycaster, pointer, camera);
    const hit = raycaster.ray.intersectPlane(seaLevel, new Vector3());
    const island = hit === null ? undefined : islands.find((spot) => isOverIsland(hit, spot));
    fly(frame(island?.key));
  });
  useEffect(() => {
    const listener = (event: MouseEvent) => onDoubleClick(event);
    element.addEventListener("dblclick", listener);
    return () => element.removeEventListener("dblclick", listener);
  }, [element]);

  // Opening a chat waits for its panel to settle, then frames its character's
  // island beside it, but only when the panel hides part of the island or the
  // character. Closing it flies back to wherever the map was before.
  const beforeChat = useRef<View | null>(null);
  useEffect(() => {
    holdViewOnClose.current = () => {
      beforeChat.current = null;
    };
    return () => {
      holdViewOnClose.current = null;
    };
  }, [holdViewOnClose]);
  const keepInViewWait = useRef<(() => void) | null>(null);
  useEffect(() => {
    keepInView.current = (points) => {
      keepInViewWait.current?.();
      // Measured after the next paint, once a chat closing with it has left the map.
      keepInViewWait.current = afterPaint(() => {
        keepInViewWait.current = null;
        const controls = controlsRef.current;
        if (controls === null) return;
        fly(
          viewShowing({
            camera,
            view: currentView(camera, controls),
            points,
            viewport: size,
            covered: covered(),
            minZoom: controls.minZoom,
          }),
        );
      });
    };
    return () => {
      keepInView.current = null;
      keepInViewWait.current?.();
      keepInViewWait.current = null;
    };
  }, [camera, size, covered, fly, keepInView]);
  const showBesideWait = useRef<(() => void) | null>(null);
  useEffect(() => {
    showBeside.current = (points, bubble, side) => {
      showBesideWait.current?.();
      showBesideWait.current = afterPaint(() => {
        showBesideWait.current = null;
        const controls = controlsRef.current;
        // A hand on the map wins.
        if (controls === null || gesturing.current) return;
        const base = covered();
        const across = bubble.width + CHARACTER_GAP_PX;
        const down = bubble.height + CHARACTER_GAP_PX;
        const room = {
          above: { top: base.top + down },
          right: { right: base.right + across },
          left: { left: across },
          below: { bottom: base.bottom + down },
        }[side];
        const next = viewShowing({
          camera,
          view: currentView(camera, controls),
          points,
          viewport: size,
          covered: { ...base, ...room },
          minZoom: controls.minZoom,
        });
        if (next !== null) fly(next);
      });
    };
    return () => {
      showBeside.current = null;
      showBesideWait.current?.();
      showBesideWait.current = null;
    };
  }, [camera, size, covered, fly, showBeside]);
  useEffect(() => {
    const onFloor = (view: View, all: View | null) =>
      all !== null && view.zoom <= all.zoom * FLOOR_SLACK;
    makeRoom.current = {
      push: (owner, dy) => {
        const controls = controlsRef.current;
        // A hand on the map wins.
        if (controls === null || gesturing.current) return;
        const view = currentView(camera, controls);
        // On the floor, the room becomes part of framing every island, which the floor holds to.
        if (onFloor(view, frame())) {
          floorRoom.current.set(owner, (floorRoom.current.get(owner) ?? 0) + dy);
          fly(frame());
          return;
        }
        const shift = targetShift(probeAt(camera, view), 0, dy, view.zoom);
        fly({ target: view.target.add(shift), zoom: view.zoom });
      },
      release: (owner) => {
        if (!floorRoom.current.delete(owner)) return;
        const controls = controlsRef.current;
        if (controls === null || gesturing.current) return;
        const all = frame();
        if (onFloor(currentView(camera, controls), all)) fly(all);
      },
    };
    return () => {
      makeRoom.current = null;
    };
  }, [camera, fly, frame, makeRoom]);
  const stopWaiting = useCallback(() => {
    waitForPanel.current?.();
    waitForPanel.current = null;
  }, []);
  // Switching chats with the panel already open moves the map only for an agent not fully on
  // screen, and then as little as it takes, never zooming in; opening the first chat also wants
  // its island in view, and frames it.
  const frameFocus = useEffectEvent((key: string, switching: boolean) => {
    const controls = controlsRef.current;
    const root = roots.current.get(key);
    if (controls === null || root === undefined || bounds === null) return;
    root.getWorldPosition(focusPoint);
    const distances = islands.map((spot) =>
      Math.hypot(focusPoint.x - spot.x, focusPoint.z - spot.z),
    );
    const nearest = distances.indexOf(Math.min(...distances));
    const island = bounds[nearest];
    const spot = islands[nearest];
    if (island === undefined || spot === undefined) return;
    const head = focusPoint.clone().setY(focusPoint.y + FOLLOW_HEIGHT * root.scale.y);
    const shown = switching
      ? [focusPoint, head]
      : [focusPoint, head, ...shorePoints(spot, island.reach), ...signsOf([spot.key])];
    const hidden = covered();
    if (onScreen(camera, shown, size, hidden)) return;
    const view = currentView(camera, controls);
    // Switching chats keeps the view from before the first move.
    beforeChat.current ??= view;
    fly(
      switching
        ? viewShowing({
            camera,
            view,
            points: shown,
            viewport: size,
            covered: hidden,
            minZoom: controls.minZoom,
          })
        : frame(spot.key),
    );
  });
  const focusedBefore = useRef<string | null>(null);
  const onFocus = useEffectEvent((key: string | null) => {
    stopWaiting();
    const switching = focusedBefore.current !== null;
    focusedBefore.current = key;
    if (key === null) {
      fly(beforeChat.current);
      beforeChat.current = null;
      return;
    }
    // The panel mounts with the chat; its width can still change as the
    // chat lays out. Wait until it holds still for a few frames, then until
    // the chat's own mount work is done, so the glide does not stutter.
    let last: DOMRect | null = null;
    let still = 0;
    let frames = 0;
    const check = () => {
      const rect = panel()?.getBoundingClientRect() ?? null;
      frames += 1;
      still = rect !== null && last !== null && sameRect(rect, last) ? still + 1 : 0;
      last = rect;
      if (still >= PANEL_STILL_FRAMES || (rect !== null && frames >= PANEL_WAIT_FRAMES)) {
        waitForPanel.current = whenIdle(() => {
          waitForPanel.current = null;
          frameFocus(key, switching);
        }, PANEL_IDLE_WAIT_MS);
      } else if (frames < PANEL_WAIT_FRAMES) {
        waitFrame();
      } else {
        waitForPanel.current = null;
      }
    };
    const waitFrame = () => {
      const request = requestAnimationFrame(check);
      waitForPanel.current = () => cancelAnimationFrame(request);
    };
    waitFrame();
  });
  useEffect(() => onFocus(focusKey), [focusKey]);
  useEffect(() => stopWaiting, [stopWaiting]);

  const onZoomTo = useEffectEvent((key: string) => fly(frame(key)));
  useEffect(() => {
    if (zoomTo !== null) onZoomTo(zoomTo.key);
  }, [zoomTo]);

  // Leaves the map alone when the spot already shows, zoomed in enough, with
  // room for the bubble; otherwise frames its island and slides the spot clear.
  const onReveal = useEffectEvent((islandKey: string, position: Vec3) => {
    const controls = controlsRef.current;
    const framed = frame(islandKey);
    if (controls === null || framed === null) return;
    const hidden = covered();
    const point = new Vector3(...position);
    const current = currentView(camera, controls);
    if (
      current.zoom >= framed.zoom * REVEAL_MIN_ZOOM &&
      bubbleRoom(camera, current, point, size, hidden).equals(ZERO)
    ) {
      return;
    }
    const shift = bubbleRoom(camera, framed, point, size, hidden);
    fly({ target: framed.target.add(shift), zoom: framed.zoom });
  });
  useEffect(() => {
    if (reveal !== null) onReveal(reveal.islandKey, reveal.position);
  }, [reveal]);
  return null;
}

/** Slides the map `dy` pixels down for the bubble `owner`, and back once it closes. */
interface MakeRoom {
  readonly push: (owner: string, dy: number) => void;
  readonly release: (owner: string) => void;
}

/** How close to the zoom floor counts as resting on it. */
const FLOOR_SLACK = 1.001;

/** True when `view` sits on or under the zoom floor without framing every island as `all` does. */
function offFloor(view: View, all: View): boolean {
  if (view.zoom > all.zoom * FLOOR_SLACK) return false;
  return view.zoom < all.zoom || view.target.distanceTo(all.target) >= 0.01;
}

/** How far in, against framing its island, the map must be to start an agent there as is. */
const REVEAL_MIN_ZOOM = 0.6;
/** The new-agent bubble's size above its spot, with a little air. */
const BUBBLE_ROOM = { width: 464, height: 372, below: 24, top: 4 };
const ZERO = new Vector3();

/**
 * How far to move the view's target so the bubble over `point` fits in the
 * part of the canvas the panel leaves visible; zero when it already does.
 * The shift stays at sea level, where the camera aims.
 */
function bubbleRoom(
  camera: OrthographicCamera,
  view: View,
  point: Vector3,
  viewport: { readonly width: number; readonly height: number },
  covered: Covered,
): Vector3 {
  const probe = probeAt(camera, view);
  const { x, y } = toScreen(point, probe, viewport);
  const half = BUBBLE_ROOM.width / 2;
  const right = Math.max(half, viewport.width - covered.right - half);
  const top = covered.top + BUBBLE_ROOM.top + BUBBLE_ROOM.height;
  const bottom = Math.max(top, viewport.height - covered.bottom - BUBBLE_ROOM.below);
  // Pixels the spot must move on screen: right and down are positive.
  const dx = x < half ? half - x : x > right ? right - x : 0;
  const dy = y < top ? top - y : y > bottom ? bottom - y : 0;
  return targetShift(probe, dx, dy, view.zoom);
}

/** Room kept between points brought into view and the edges of the visible canvas. */
const KEEP_IN_VIEW_MARGIN = 48;
/** Room kept round every island when framing them all, at the edge of the visible canvas. */
const FRAME_ALL_GUTTER = 40;
/** Added to `FRAME_ALL_GUTTER` on the right when framing every island. */
const FRAME_ALL_RIGHT_EXTRA = -40;

/**
 * The view nearest `view` that shows every point in the part of the canvas the
 * panel leaves visible: slid just far enough, and zoomed out only when they
 * cannot fit otherwise. Null when they all show already.
 */
function viewShowing(input: {
  readonly camera: OrthographicCamera;
  readonly view: View;
  readonly points: ReadonlyArray<Vector3>;
  readonly viewport: { readonly width: number; readonly height: number };
  /** With `left`, room kept on the left too, e.g. for a bubble beside the points. */
  readonly covered: Covered & { readonly left?: number };
  readonly minZoom: number;
}): View | null {
  const { view, points, viewport } = input;
  if (points.length === 0) return null;
  const probe = probeAt(input.camera, view);
  const screen = points.map((point) => toScreen(point, probe, viewport));
  const xs = screen.map((p) => p.x);
  const ys = screen.map((p) => p.y);
  const left = (input.covered.left ?? 0) + KEEP_IN_VIEW_MARGIN;
  const right = Math.max(left, viewport.width - input.covered.right - KEEP_IN_VIEW_MARGIN);
  const top = input.covered.top + KEEP_IN_VIEW_MARGIN;
  const bottom = Math.max(top, viewport.height - input.covered.bottom - KEEP_IN_VIEW_MARGIN);
  // Zooming keeps the middle of the canvas still and scales everything about it.
  const fit = Math.min(
    1,
    (right - left) / Math.max(1, Math.max(...xs) - Math.min(...xs)),
    (bottom - top) / Math.max(1, Math.max(...ys) - Math.min(...ys)),
  );
  // Only ever out, and never in to the floor: a view already past it stays as far out.
  const zoom = Math.min(view.zoom, Math.max(input.minZoom, view.zoom * fit));
  const scale = zoom / view.zoom;
  const scaled = (values: ReadonlyArray<number>, middle: number) =>
    values.map((value) => middle + (value - middle) * scale);
  const dx = edgeShift(scaled(xs, viewport.width / 2), left, right);
  const dy = edgeShift(scaled(ys, viewport.height / 2), top, bottom);
  if (dx === 0 && dy === 0 && zoom === view.zoom) return null;
  return { target: view.target.clone().add(targetShift(probe, dx, dy, zoom)), zoom };
}

/** How far to move values, all at once, to bring them between `low` and `high`. */
function edgeShift(values: ReadonlyArray<number>, low: number, high: number): number {
  const min = Math.min(...values);
  const max = Math.max(...values);
  // Too spread out to fit even zoomed all the way out: centre them instead.
  if (max - min > high - low) return (low + high - min - max) / 2;
  return min < low ? low - min : max > high ? high - max : 0;
}

/** A copy of the camera placed for `view`, to measure with. */
function probeAt(camera: OrthographicCamera, view: View): OrthographicCamera {
  const probe = camera.clone();
  probe.position.copy(view.target).add(CAMERA_OFFSET);
  probe.lookAt(view.target);
  probe.zoom = view.zoom;
  probe.updateProjectionMatrix();
  probe.updateMatrixWorld();
  return probe;
}

/** Where `point` shows on the canvas, in pixels from its top left corner. */
function toScreen(
  point: Vector3,
  camera: OrthographicCamera,
  viewport: { readonly width: number; readonly height: number },
): { readonly x: number; readonly y: number } {
  const projected = point.clone().project(camera);
  return {
    x: ((projected.x + 1) / 2) * viewport.width,
    y: ((1 - projected.y) / 2) * viewport.height,
  };
}

/**
 * How far to move the view's target, at `zoom`, so what shows on screen moves
 * `dx` right and `dy` down. The shift stays at sea level, where the camera aims.
 */
function targetShift(probe: OrthographicCamera, dx: number, dy: number, zoom: number): Vector3 {
  // Moving the target the other way moves the spot this way on screen.
  const shift = new Vector3(-dx, dy, 0)
    .transformDirection(probe.matrixWorld)
    .multiplyScalar(Math.hypot(dx, dy) / zoom);
  const sight = new Vector3().copy(CAMERA_OFFSET).normalize();
  return shift.addScaledVector(sight, -shift.y / sight.y);
}

const FLIGHT_MS = 450;
const PANEL_STILL_FRAMES = 2;
const PANEL_WAIT_FRAMES = 60;
/** The longest a settled panel waits for the chat to finish its work before the camera glides. */
const PANEL_IDLE_WAIT_MS = 300;
const SHORE_SAMPLES = 16;
const flightTarget = new Vector3();
const focusPoint = new Vector3();

function sameRect(a: DOMRect, b: DOMRect): boolean {
  return a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;
}

/** Points around an island's shoreline at sea level, `reach` out into the shallows. */
function shorePoints(spot: IslandSpot, reach: number): Vector3[] {
  const radius = spot.shoreRadius + reach;
  return Array.from({ length: SHORE_SAMPLES }, (_, index) => {
    const angle = (index / SHORE_SAMPLES) * Math.PI * 2;
    return new Vector3(spot.x + Math.cos(angle) * radius, 0, spot.z + Math.sin(angle) * radius);
  });
}

/** True when every point falls inside the part of the canvas the panel leaves visible. */
function onScreen(
  camera: OrthographicCamera,
  points: ReadonlyArray<Vector3>,
  viewport: { readonly width: number; readonly height: number },
  covered: Covered,
): boolean {
  camera.updateMatrixWorld();
  return points.every((point) => {
    const { x, y } = toScreen(point, camera, viewport);
    return (
      x >= 0 &&
      x <= viewport.width - covered.right &&
      y >= covered.top &&
      y <= viewport.height - covered.bottom
    );
  });
}

/** Moves the map as little as it takes to show `points` with room for `bubble` on their `side`. */
type ShowBeside = (
  points: ReadonlyArray<Vector3>,
  bubble: { readonly width: number; readonly height: number },
  side: BubbleSide,
) => void;

/** How far in from each edge something sits over the canvas, in pixels. */
interface Covered {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** Where the map looks and how far in it is zoomed. */
interface View {
  readonly target: Vector3;
  readonly zoom: number;
}

function currentView(camera: OrthographicCamera, controls: MapControls): View {
  return { target: controls.target.clone(), zoom: camera.zoom };
}

function applyView(camera: OrthographicCamera, controls: MapControls, view: View) {
  controls.target.copy(view.target);
  camera.position.copy(view.target).add(CAMERA_OFFSET);
  camera.zoom = view.zoom;
  camera.updateProjectionMatrix();
  controls.update();
}

/** The view that fits `bounds` into the part of the canvas the panel and bars leave visible. */
function frameView(input: {
  readonly camera: OrthographicCamera;
  readonly maxZoom: number;
  readonly bounds: ReadonlyArray<Bounds>;
  /** Points that must show too, like the corners of the islands' signs. */
  readonly signs: ReadonlyArray<Vector3>;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly covered: Covered;
  /** Pixels kept at the right and on the other sides; without it, the ground fills 1/1.15 of each side. */
  readonly gutter: { readonly sides: number; readonly right: number } | undefined;
}): View {
  const { bounds, viewport, gutter } = input;
  // Keep a usable strip of world even when the panel covers most of the canvas.
  const coveredRight = Math.max(0, Math.min(input.covered.right, viewport.width - 320));
  const coveredTop = Math.max(0, Math.min(input.covered.top, viewport.height / 4));
  const coveredBottom = Math.max(0, Math.min(input.covered.bottom, viewport.height / 4));
  const first = bounds[0]!;
  const target = new Vector3((first.minX + first.maxX) / 2, 0, (first.minZ + first.maxZ) / 2);
  // Measured on a copy, so the real camera only moves when the view is applied.
  const probe = probeAt(input.camera, { target, zoom: 1 });
  const { left, right, bottom, top } = screenExtent(probe, bounds, input.signs);
  const middleX = (left + right) / 2;
  const middleY = (bottom + top) / 2;
  const width = right - left;
  const height = top - bottom;
  const shownWidth = viewport.width - coveredRight;
  const shownHeight = viewport.height - coveredTop - coveredBottom;
  // Not held to a minimum: framing every island is what sets the zoom floor.
  const zoom = Math.min(
    input.maxZoom,
    gutter === undefined
      ? shownWidth / (width * 1.15)
      : Math.max(1, shownWidth - gutter.sides - gutter.right) / width,
    gutter === undefined
      ? shownHeight / (height * 1.15)
      : Math.max(1, shownHeight - 2 * gutter.sides) / height,
  );
  // Slide the middle onto the middle of the part of the canvas the panel and bars leave visible.
  // A wider right gutter moves the middle left by half the difference, a narrower one right.
  const rightExtra = gutter === undefined ? 0 : gutter.right - gutter.sides;
  const dx = -middleX * zoom - (rightExtra + coveredRight) / 2;
  const dy = middleY * zoom + (coveredTop - coveredBottom) / 2;
  return { target: target.add(targetShift(probe, dx, dy, zoom)), zoom };
}

/**
 * How far `bounds` and `extra` points reach on `probe`'s screen at zoom 1 (one unit per
 * pixel). Islands are round, so this traces a ring inside each box rather than its
 * corners, which would stick out on every side of the tilted view. At sea level the ring
 * takes in the shallows around the sand; up high, it is the island's own.
 */
function screenExtent(
  probe: OrthographicCamera,
  bounds: ReadonlyArray<Bounds>,
  extra: ReadonlyArray<Vector3>,
) {
  let left = Infinity;
  let right = -Infinity;
  let bottom = Infinity;
  let top = -Infinity;
  const point = new Vector3();
  const measure = () => {
    point.applyMatrix4(probe.matrixWorldInverse);
    left = Math.min(left, point.x);
    right = Math.max(right, point.x);
    bottom = Math.min(bottom, point.y);
    top = Math.max(top, point.y);
  };
  for (const island of bounds) {
    const centerX = (island.minX + island.maxX) / 2;
    const centerZ = (island.minZ + island.maxZ) / 2;
    const halfX = (island.maxX - island.minX) / 2;
    const halfZ = (island.maxZ - island.minZ) / 2;
    for (let index = 0; index < SHORE_SAMPLES; index += 1) {
      const angle = (index / SHORE_SAMPLES) * Math.PI * 2;
      for (const [y, reach] of [
        [-0.6, island.reach],
        [SIGN_TOP, 0],
      ] as const) {
        point.set(
          centerX + Math.cos(angle) * (halfX + reach),
          y,
          centerZ + Math.sin(angle) * (halfZ + reach),
        );
        measure();
      }
    }
  }
  for (const corner of extra) {
    point.copy(corner);
    measure();
  }
  return { left, right, bottom, top };
}

/** The new-agent piles on an island nobody works at, with where their buttons sit in the world. */
function freePiles(
  island: WorldIsland,
  definition: WorldDefinition,
): Array<{ readonly slotIndex: number; readonly position: Vec3 }> {
  const { area: areaId, marker } = definition.archipelago.newAgents;
  const area = island.definition.areas[areaId];
  if (area?.kind !== "fixed") return [];
  const taken = new Set(
    island.characters.filter((c) => c.placement.area === areaId).map((c) => c.placement.slotIndex),
  );
  return area.slots.flatMap((slot, slotIndex) => {
    if (taken.has(slotIndex)) return [];
    // The marker sits in the slot's frame: +z is the way the slot faces.
    const sin = Math.sin(slot.facing);
    const cos = Math.cos(slot.facing);
    const position: Vec3 = [
      island.offset[0] + slot.position[0] + marker[0] * cos + marker[2] * sin,
      island.offset[1] + slot.position[1] + marker[1],
      island.offset[2] + slot.position[2] - marker[0] * sin + marker[2] * cos,
    ];
    return [{ slotIndex, position }];
  });
}

/** Whether `at`, in the island's frame, is on the new-agent slot `slotIndex`. */
function nearSlot(
  island: WorldIsland,
  definition: WorldDefinition,
  slotIndex: number,
  at: Vec3,
): boolean {
  const area = island.definition.areas[definition.archipelago.newAgents.area];
  const slot = area?.kind === "fixed" ? area.slots[slotIndex] : undefined;
  // Piles sit about 4 apart, so a unit's slack only ever matches one.
  return slot !== undefined && Math.hypot(slot.position[0] - at[0], slot.position[2] - at[2]) < 1;
}

/** Each island's ground in world coordinates. */
/** Each island's ground, and its shallows' reach: wider round `wideKey`, the open chat's island. */
function archipelagoBounds(
  islands: ReadonlyArray<WorldIsland>,
  wideKey: string | null,
): Bounds[] | null {
  if (islands.length === 0) return null;
  return islands.map(({ key, offset, definition }) => {
    const island = islandBounds(definition);
    return {
      minX: offset[0] + island.minX,
      maxX: offset[0] + island.maxX,
      minZ: offset[2] + island.minZ,
      maxZ: offset[2] + island.maxZ,
      reach: key === wideKey ? WIDE_LAGOON_REACH : LAGOON_REACH,
    };
  });
}

const QUIET_CHECK_MS = 5000;
const REST_CHECK_MS = 30_000;

/** The current time, refreshed every `intervalMs` while given; null pauses it. */
function useClock(intervalMs: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (intervalMs === null) return;
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/** Requests frames for idle animations at a low, fixed rate, and none while hidden. */
function AmbientTicker({ fps }: { readonly fps: number }) {
  const invalidate = useThree((state) => state.invalidate);
  useEffect(() => {
    if (fps <= 0) return;
    let timer: number | null = null;
    const sync = () => {
      const visible = document.visibilityState === "visible";
      if (visible && timer === null) timer = window.setInterval(() => invalidate(), 1000 / fps);
      if (!visible && timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      if (timer !== null) window.clearInterval(timer);
    };
  }, [fps, invalidate]);
  return null;
}

/** Remembers island cells, placements and work pacing so nothing jumps across updates. */
function createArchipelagoMemory() {
  let previous = EMPTY_ARCHIPELAGO_MEMORY;
  let beats = EMPTY_BEAT_GATE;
  let layout: string | null = null;
  return {
    resolve(input: {
      readonly facts: ReadonlyArray<CharacterFacts>;
      readonly definition: WorldDefinition;
      readonly sizes: ReadonlyArray<WorldDefinition>;
      readonly projectOrder: ReadonlyArray<string>;
      readonly hueCount: number;
      readonly hatCount: number;
      readonly chosenHues: Readonly<Record<string, number>>;
      /** Last clock tick; a new one re-checks pacing, quiet threads and reply ages. */
      readonly checkedAt: number;
      readonly requested: ReadonlyMap<string, SlotRequest>;
      readonly ghosts: ReadonlyMap<string, Vec3>;
      readonly columns: number;
      readonly mainland: ReadonlySet<string>;
    }): WorldIsland[] {
      const { movement } = input.definition;
      const now = Math.max(input.checkedAt, Date.now());
      const paced = gateBeats({
        facts: ageReplies(input.facts, now),
        previous: beats,
        now,
        dwellMs: movement.beatSeconds * 1000,
        quietMs: movement.quietSeconds * 1000,
      });
      beats = paced.gate;
      // When the set of islands changes, they pack up again from the top.
      const nextLayout = input.projectOrder.join("|");
      if (layout !== null && layout !== nextLayout) previous = { ...previous, cells: new Map() };
      layout = nextLayout;
      const result = resolveArchipelago({ ...input, facts: paced.facts, previous });
      previous = result.memory;
      return result.islands;
    },
  };
}

/** A prop at every fixed slot, plus one under each character in an anchored area. */
function buildFurniture(
  definition: WorldDefinition,
  characters: ReadonlyArray<WorldCharacter>,
): FurnitureSpot[] {
  const spots: FurnitureSpot[] = [];
  for (const area of Object.values(definition.areas)) {
    if (area.kind !== "fixed") continue;
    for (const slot of area.slots) {
      const kind = slot.prop ?? area.slotProp;
      if (kind === undefined) continue;
      spots.push({
        kind,
        position: slot.position,
        facing: slot.facing,
        scale: area.slotPropScale ?? 1,
      });
    }
  }
  for (const character of characters) {
    const area = definition.areas[character.placement.area];
    if (area?.kind !== "anchored" || area.slotProp === undefined) continue;
    spots.push({
      kind: area.slotProp,
      position: character.placement.position,
      facing: character.placement.facing,
      scale: definition.movement.kidScale,
    });
  }
  return spots;
}

const validatedDefinitions = new WeakSet<WorldDefinition>();
function assertValidDefinition(definition: WorldDefinition) {
  if (validatedDefinitions.has(definition)) return;
  validatedDefinitions.add(definition);
  const errors = validateWorldDefinition(definition);
  if (errors.length > 0) throw new Error(`Invalid world definition:\n${errors.join("\n")}`);
}

/** The most recently updated unarchived thread of an island in a worktree, its subagents aside. */
function latestShellIn(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  islandOf: ReadonlyMap<string, string>,
  island: string,
  worktreePath: string | null,
  folder: string,
): ScopedThreadRef | null {
  let best: EnvironmentThreadShell | null = null;
  for (const thread of threads) {
    if (thread.archivedAt != null || thread.lineage.relationshipToParent === "subagent") continue;
    if (thread.worktreePath !== worktreePath && thread.worktreePath !== folder) continue;
    const projectKey = scopedProjectKey({
      environmentId: thread.environmentId,
      projectId: thread.projectId,
    });
    if ((islandOf.get(projectKey) ?? projectKey) !== island) continue;
    if (best === null || thread.updatedAt > best.updatedAt) best = thread;
  }
  return best === null ? null : { environmentId: best.environmentId, threadId: best.id };
}

/**
 * The most recently active agent working in a worktree, its subagents aside. The project
 * folder's agents have no worktree path, so `null` finds them (`folder` catches any that do).
 */
function latestThreadIn(
  island: WorldIsland | undefined,
  worktreePath: string | null,
  folder: string,
): ScopedThreadRef | null {
  let best: { readonly ref: ScopedThreadRef; readonly rank: string } | null = null;
  for (const { facts } of island?.characters ?? []) {
    if (facts.worktreePath !== worktreePath && facts.worktreePath !== folder) continue;
    const rank = `${facts.kid ? 0 : 1}${facts.lastReplyAt}`;
    if (best === null || rank > best.rank) best = { ref: facts.ref, rank };
  }
  return best?.ref ?? null;
}
