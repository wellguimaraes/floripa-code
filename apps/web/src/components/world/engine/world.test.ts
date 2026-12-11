import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { FixedArea, Vec3, WorldDefinition } from "../definition/types";
import { validateWorldDefinition } from "../definition/validate";
import { ISLAND_SIZES, islandWorlds } from "../definitions/island";
import {
  EMPTY_ARCHIPELAGO_MEMORY,
  islandOffsets,
  islandRadius,
  resolveArchipelago,
  arrangementColumns,
  fittingSize,
  type IslandArrangement,
  suggestHue,
} from "./archipelago";
import { EMPTY_BEAT_GATE, gateBeats, type BeatGate } from "./beats";
import type { CharacterFacts } from "./facts";
import { planRoute } from "./route";
import { resolveIntent } from "./rules";
import type { Placement } from "./slots";
import { resolveWorld } from "./world";

const testWorld: WorldDefinition = {
  terrain: [{ shape: "box", kind: "grass", center: [5, 0], size: [10, 6] }],
  props: [],
  areas: {
    desks: {
      kind: "fixed",
      entry: "a",
      slots: [0, 1, 2].map((x) => ({ position: [x, 0, 0] as const, facing: 0 })),
    },
    beach: { kind: "fixed", entry: "c", slots: [{ position: [10, 0, 10], facing: 0 }] },
    kidDesks: {
      kind: "anchored",
      anchor: "parent",
      offsets: [{ position: [0, 0, 1], facing: 0 }],
    },
  },
  roads: {
    nodes: { a: [0, 0, 5], b: [5, 0, 5], c: [10, 0, 5], shortcut: [5, 0, 50] },
    edges: [
      ["a", "b"],
      ["b", "c"],
      ["a", "shortcut"],
      ["shortcut", "c"],
    ],
  },
  rules: [
    { when: { kid: true, status: "working" }, go: "kidDesks", do: "type" },
    { when: { status: ["working", "approval"] }, go: "desks", do: "type" },
    { when: { status: "ready", unread: true }, go: "beach", do: "wave" },
  ],
  fallback: { go: "beach", do: "sleep" },
  activities: { type: { pose: "mine" }, wave: { pose: "wave" }, sleep: { pose: "lie" } },
  movement: {
    walkSpeed: 1,
    walkFps: 30,
    beatSeconds: 8,
    quietSeconds: 45,
    kidSpeedScale: 1,
    characterScale: 1,
    kidScale: 0.5,
  },
  archipelago: {
    columns: 2,
    gap: 2,
    sign: { position: [0, 0, 0], facing: 0 },
    manager: { position: [0, 0, 0], facing: 0 },
    ripple: { when: [{ status: "approval" }], fps: 20 },
    newAgents: { area: "desks", marker: [0, 1, 0] },
    whales: { intervalSeconds: [20, 45], leapSeconds: 3, offshore: [1, 2], fps: 30 },
  },
};

let counter = 0;
const character = (overrides: Partial<CharacterFacts> = {}): CharacterFacts => {
  counter += 1;
  const key = overrides.key ?? `env:thread-${counter}`;
  return {
    key,
    ref: { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make(key) },
    title: key,
    createdAt: `2026-01-01T00:00:${String(counter).padStart(2, "0")}.000Z`,
    lastReplyAt: "2026-01-01T00:00:00.000Z",
    replyAgeSeconds: 0,
    status: "working",
    unread: false,
    kid: false,
    parentKey: null,
    hasWorkingKids: false,
    backgroundTask: false,
    subagentCount: 1,
    beat: 0,
    quiet: false,
    provider: "codex",
    lookSeed: key,
    projectKey: "env:project",
    worktreePath: null,
    ...overrides,
  };
};

const resolve = (facts: CharacterFacts[], previous = new Map<string, Placement>()) =>
  new Map(resolveWorld({ facts, definition: testWorld, previous }).map((c) => [c.facts.key, c]));

describe("resolveIntent", () => {
  it("takes the first matching rule, matching lists and every listed fact", () => {
    expect(resolveIntent(character({ status: "approval" }), testWorld)).toEqual({
      go: "desks",
      do: "type",
    });
    expect(resolveIntent(character({ status: "ready", unread: true }), testWorld).do).toBe("wave");
    expect(resolveIntent(character({ status: "ready", unread: false }), testWorld)).toEqual(
      testWorld.fallback,
    );
  });

  it("winds a rester down as its last reply ages: celebrate, sit, then lie", () => {
    const [island] = islandWorlds;
    const ages = [60, 30 * 60, 3 * 60 * 60, 2 * 24 * 60 * 60];
    expect(
      ages.map((replyAgeSeconds) => {
        const { go, do: activity } = resolveIntent(
          character({ status: "ready", replyAgeSeconds }),
          island!,
        );
        return `${go}:${activity}`;
      }),
    ).toEqual(["beach:celebrate", "beach:sit", "beach:sleep", "beach:sleep"]);
  });

  it("asks for frames only for agents at work, so everyone else holds still", () => {
    const [island] = islandWorlds;
    const day = 24 * 60 * 60;
    const cases: Array<[Partial<CharacterFacts>, boolean]> = [
      [{ status: "working" }, true],
      [{ status: "working", quiet: true }, true],
      [{ status: "waiting", hasWorkingKids: true }, true],
      [{ kid: true, parentKey: "env:parent", status: "working" }, true],
      [{ status: "approval" }, false],
      [{ status: "input" }, false],
      [{ status: "failed" }, false],
      [{ status: "limited" }, false],
      [{ status: "ready", backgroundTask: true }, false],
      [{ kid: true, parentKey: "env:parent", status: "ready" }, false],
      ...[60, 30 * 60, 3 * 60 * 60, 2 * day].map(
        (replyAgeSeconds): [Partial<CharacterFacts>, boolean] => [
          { status: "ready", replyAgeSeconds },
          false,
        ],
      ),
    ];
    for (const [facts, moves] of cases) {
      const activity = resolveIntent(character(facts), island!).do;
      expect({ facts, moves: island!.activities[activity]?.ambientFps !== undefined }).toEqual({
        facts,
        moves,
      });
    }
  });

  it("waits at the pile for a background command, but digs beside a working subagent", () => {
    const [island] = islandWorlds;
    const waiting = { status: "waiting" as const, backgroundTask: true };
    expect(resolveIntent(character(waiting), island!)).toMatchObject({ go: "mine", do: "wait" });
    // A finished run that left a dev server up stays at the pile too.
    expect(
      resolveIntent(character({ status: "ready", backgroundTask: true }), island!),
    ).toMatchObject({ go: "mine", do: "wait" });
    expect(island!.activities.wait?.pose).toBe("sitUp");
    expect(resolveIntent(character({ ...waiting, hasWorkingKids: true }), island!)).toMatchObject({
      go: "mine",
      do: "mine",
    });
    // Its session closed while the subagent works on: still at the pile, so the subagent
    // working beside it is not digging on the beach.
    expect(
      resolveIntent(character({ status: "ready", hasWorkingKids: true }), island!),
    ).toMatchObject({ go: "mine", do: "mine" });
  });

  it("rests a done kid on the beach, and keeps one waiting on its own kid at the pile", () => {
    const [island] = islandWorlds;
    const kid = { kid: true, parentKey: "env:parent" };
    expect(resolveIntent(character({ ...kid, status: "ready" }), island!).go).toBe("beach");
    expect(resolveIntent(character({ ...kid, status: "waiting" }), island!).go).toBe("beach");
    for (const status of ["ready", "waiting"] as const) {
      expect(resolveIntent(character({ ...kid, status, hasWorkingKids: true }), island!)).toEqual({
        go: "helpers",
        do: "idle",
      });
    }
  });
});

describe("resolveWorld", () => {
  it("keeps everyone's slot when a character leaves the area", () => {
    const people = [character(), character(), character()];
    const before = resolve(people);
    const previous = new Map([...before].map(([key, c]) => [key, c.placement]));

    const after = resolve(people.slice(1), previous);
    for (const person of people.slice(1)) {
      expect(after.get(person.key)!.placement.slotIndex).toBe(
        before.get(person.key)!.placement.slotIndex,
      );
    }
  });

  it("gives distinct slots and queues extras beside the entry when an area is full", () => {
    const world = resolve([character(), character(), character(), character()]);
    const slots = [...world.values()].map((c) => c.placement.slotIndex).toSorted();
    expect(slots).toEqual([0, 1, 2, 3]);
    const overflow = [...world.values()].find((c) => c.placement.slotIndex === 3)!;
    expect(overflow.placement.area).toBe("desks");
  });

  it("fills spillover spots in order before queueing at the entry", () => {
    const world: WorldDefinition = {
      ...testWorld,
      areas: {
        ...testWorld.areas,
        beach: {
          ...(testWorld.areas.beach as FixedArea),
          spillover: [{ position: [11, 0, 11], facing: 0 }],
        },
      },
    };
    const people = [1, 2, 3].map(() => character({ status: "ready" }));
    const placed = resolveWorld({ facts: people, definition: world, previous: new Map() });
    expect(placed.map((c) => c.placement.position).toSorted()).toEqual([
      [10, 0, 10],
      [11, 0, 11],
      // Past the spillover, the queue starts beside the entry node "c".
      [10 - 1.5 * 0.9, 0, 5 + 0.9],
    ]);
  });

  it("puts a new character on the slot it asked for when that slot is free", () => {
    const sitter = character();
    const asker = character();
    const first = resolve([sitter]);
    const taken = first.get(sitter.key)!.placement.slotIndex;
    const free = [0, 1, 2].find((slot) => slot !== taken)!;
    const previous = new Map([[sitter.key, first.get(sitter.key)!.placement]]);
    const placed = (slotIndex: number) =>
      resolveWorld({
        facts: [sitter, asker],
        definition: testWorld,
        previous,
        requested: new Map([[asker.key, { area: "desks", slotIndex }]]),
      }).find((c) => c.facts.key === asker.key)!.placement.slotIndex;
    expect(placed(free)).toBe(free);
    // A taken slot is not stolen from the one already there.
    expect(placed(taken)).not.toBe(taken);
  });

  it("lines resters up by when they stopped, closing the gap when one leaves", () => {
    const world: WorldDefinition = {
      ...testWorld,
      areas: {
        ...testWorld.areas,
        beach: {
          kind: "fixed",
          entry: "c",
          lineUp: true,
          slots: [0, 1, 2].map((x) => ({ position: [x, 0, 10] as const, facing: 0 })),
          spillover: [{ position: [0, 0, 11], facing: 0 }],
        },
        pier: {
          kind: "fixed",
          entry: "c",
          lineUp: true,
          slots: [{ position: [-2, 0, 10], facing: 0 }],
        },
      },
      rules: [{ when: { status: "waiting" }, go: "pier", do: "sleep" }, ...testWorld.rules],
    };
    const rester = (second: number) =>
      character({ status: "ready", lastReplyAt: `2026-01-01T00:01:0${second}.000Z` });
    const [first, second, third, fourth] = [rester(1), rester(2), rester(3), rester(4)];
    const slotsOf = (facts: CharacterFacts[]) =>
      resolveWorld({ facts, definition: world, previous: new Map() }).map((c) => [
        c.facts.key,
        c.placement.slotIndex,
      ]);

    expect(slotsOf([third!, first!, second!])).toEqual([
      [third!.key, 2],
      [first!.key, 0],
      [second!.key, 1],
    ]);
    expect(slotsOf([first!, third!])).toEqual([
      [first!.key, 0],
      [third!.key, 1],
    ]);
    // Out of slots, the one who stopped first moves back to the spillover.
    expect(slotsOf([first!, second!, third!, fourth!]).map(([, slot]) => slot)).toEqual([
      3, 0, 1, 2,
    ]);

    // The first leaves, but its copy still stands on its towel: nobody moves up yet, and a
    // newcomer joins the end of the line, past the copy.
    const previous = new Map(
      resolveWorld({ facts: [first!, second!, third!], definition: world, previous: new Map() })
        .filter((c) => c.facts.key !== first!.key)
        .map((c) => [c.facts.key, c.placement]),
    );
    const slotsHeld = (facts: CharacterFacts[], ghosts: ReadonlyMap<string, Vec3>) =>
      resolveWorld({ facts, definition: world, previous, ghosts }).map((c) => [
        c.facts.key,
        c.placement.slotIndex,
      ]);
    const ghost = new Map<string, Vec3>([[first!.key, [0, 0, 10]]]);
    const away = { ...first!, status: "working" as const };
    expect(slotsHeld([away, second!, third!], ghost).slice(1)).toEqual([
      [second!.key, 1],
      [third!.key, 2],
    ]);
    expect(slotsHeld([away, second!, third!, fourth!], ghost).slice(1)).toEqual([
      [second!.key, 1],
      [third!.key, 2],
      [fourth!.key, 3],
    ]);
    // The moment the first walks off, before its copy shows up, the line already holds.
    const lined = new Map(
      resolveWorld({
        facts: [first!, second!, third!],
        definition: world,
        previous: new Map(),
      }).map((c) => [c.facts.key, c.placement]),
    );
    expect(
      resolveWorld({ facts: [away, second!, third!], definition: world, previous: lined })
        .slice(1)
        .map((c) => [c.facts.key, c.placement.slotIndex]),
    ).toEqual([
      [second!.key, 1],
      [third!.key, 2],
    ]);
    // With the line otherwise empty, a newcomer stands next to the copy, not at the far end.
    expect(
      resolveWorld({
        facts: [away, fourth!],
        definition: world,
        previous: new Map(),
        ghosts: ghost,
      })
        .slice(1)
        .map((c) => [c.facts.key, c.placement.slotIndex]),
    ).toEqual([[fourth!.key, 1]]);
    // Once the copy is gone, the line closes up.
    expect(slotsHeld([away, second!, third!], new Map()).slice(1)).toEqual([
      [second!.key, 0],
      [third!.key, 1],
    ]);
    // Moving on along the line, to the pier, leaves no copy: the beach closes up at once.
    const fishing = { ...first!, status: "waiting" as const };
    const moved = resolveWorld({
      facts: [fishing, second!, third!],
      definition: world,
      previous: lined,
    });
    expect(moved.map((c) => [c.placement.area, c.placement.slotIndex, c.placement.line])).toEqual([
      ["pier", 0, true],
      ["beach", 0, true],
      ["beach", 1, true],
    ]);
  });

  it("carries the island's beach line on out along the pier, oldest furthest out", () => {
    const [island] = islandWorlds;
    const beach = island!.areas.beach as FixedArea;
    const towels = beach.slots.length;
    const resters = Array.from({ length: towels + 2 }, (_, index) =>
      character({
        status: "ready",
        lastReplyAt: `2026-01-01T00:${String(index).padStart(2, "0")}:00.000Z`,
      }),
    );
    const placed = resolveWorld({ facts: resters, definition: island!, previous: new Map() });
    expect(
      placed.map((c) => [c.placement.area, c.placement.slotIndex, c.placement.fishing]),
    ).toEqual([
      ["beach", towels + 1, true],
      ["beach", towels, true],
      ...Array.from({ length: towels }, (_, index) => ["beach", index, undefined]),
    ]);
  });

  it("lines a family up as one block, placed by its latest reply", () => {
    const world: WorldDefinition = {
      ...testWorld,
      areas: {
        ...testWorld.areas,
        beach: {
          kind: "fixed",
          entry: "c",
          lineUp: true,
          slots: [0, 1, 2, 3].map((x) => ({ position: [x, 0, 10] as const, facing: 0 })),
        },
      },
    };
    const rester = (second: number, overrides: Partial<CharacterFacts> = {}) =>
      character({
        status: "ready",
        lastReplyAt: `2026-01-01T00:01:0${second}.000Z`,
        ...overrides,
      });
    const parent = rester(4);
    const kid = rester(1, { kid: true, parentKey: parent.key });
    const [early, late] = [rester(2), rester(3)];
    const slots = new Map(
      resolveWorld({
        facts: [kid, early, late, parent],
        definition: world,
        previous: new Map(),
      }).map((c) => [c.facts.key, c.placement.slotIndex]),
    );
    // Alone, the kid would sit first in line, three towels from its parent.
    expect(slots).toEqual(
      new Map([
        [early.key, 0],
        [late.key, 1],
        [kid.key, 2],
        [parent.key, 3],
      ]),
    );
  });

  it("seats a newcomer at the free slot nearest its family", () => {
    const world: WorldDefinition = {
      ...testWorld,
      areas: {
        ...testWorld.areas,
        desks: {
          kind: "fixed",
          entry: "a",
          slots: [0, 1, 2, 3, 4, 5].map((x) => ({ position: [x, 0, 0] as const, facing: 0 })),
        },
      },
    };
    const desk = (slotIndex: number) => ({
      area: "desks",
      slotIndex,
      position: [slotIndex, 0, 0] as const,
      facing: 0,
      entry: "a",
    });
    const [parent, stranger] = [character(), character()];
    // Asking for approval, the kid leaves its parent's side for the desks.
    const kid = character({ kid: true, parentKey: parent.key, status: "approval" });
    const placed = resolveWorld({
      facts: [parent, stranger, kid],
      definition: world,
      previous: new Map([
        [parent.key, desk(4)],
        [stranger.key, desk(3)],
      ]),
    });
    expect(placed.find((c) => c.facts.key === kid.key)!.placement.slotIndex).toBe(5);
  });

  describe("with worktrees", () => {
    // Four desks in a row, each within reach of only its neighbours.
    const world: WorldDefinition = {
      ...testWorld,
      areas: {
        ...testWorld.areas,
        desks: {
          kind: "fixed",
          entry: "a",
          worktreeReach: 1.1,
          slots: [0, 1, 2, 3].map((x) => ({ position: [x, 0, 0] as const, facing: 0 })),
        },
      },
    };
    const desk = (slotIndex: number) => ({
      area: "desks",
      slotIndex,
      position: [slotIndex, 0, 0] as const,
      facing: 0,
      entry: "a",
    });
    const slotsOf = (facts: CharacterFacts[], previous: Map<string, Placement>) =>
      new Map(
        resolveWorld({ facts, definition: world, previous }).map((c) => [
          c.facts.key,
          c.placement.slotIndex,
        ]),
      );

    it("seats agents sharing a worktree side by side", () => {
      const crew = [0, 1, 2].map(() => character({ worktreePath: "/wt/a" }));
      const slots = [...slotsOf(crew, new Map()).values()].toSorted();
      expect(slots[2]! - slots[0]!).toBe(2);
    });

    it("moves an agent cut off from its worktree in beside the rest", () => {
      const [left, cutOff, loner] = [
        character({ worktreePath: "/wt/a" }),
        character({ worktreePath: "/wt/a" }),
        character({ worktreePath: "/wt/b" }),
      ];
      const previous = new Map([
        [left!.key, desk(0)],
        [loner!.key, desk(2)],
        [cutOff!.key, desk(3)],
      ]);
      const slots = slotsOf([left!, cutOff!, loner!], previous);
      expect(slots.get(left!.key)).toBe(0);
      expect(slots.get(cutOff!.key)).toBe(1);
      expect(slots.get(loner!.key)).toBe(2);
    });

    it("moves a neighbour outside any worktree aside to make room", () => {
      const [mate, bystander, other, newcomer] = [
        character({ worktreePath: "/wt/a" }),
        character(),
        character(),
        character({ worktreePath: "/wt/a" }),
      ];
      const previous = new Map([
        [mate!.key, desk(0)],
        [bystander!.key, desk(1)],
        [other!.key, desk(3)],
      ]);
      const all = [mate!, bystander!, other!, newcomer!];
      const placed = resolveWorld({ facts: all, definition: world, previous });
      const slots = new Map(placed.map((c) => [c.facts.key, c.placement.slotIndex]));
      expect(slots.get(bystander!.key)).toBe(2);
      expect(slots.get(other!.key)).toBe(3);
      // The bystander's copy stands on the spot it left: the newcomer waits elsewhere.
      expect(slots.get(newcomer!.key)).not.toBe(1);
      const after = new Map(placed.map((c) => [c.facts.key, c.placement]));
      const copy = new Map([[bystander!.key, desk(1).position]]);
      expect(
        resolveWorld({ facts: all, definition: world, previous: after, ghosts: copy }).find(
          (c) => c.facts.key === newcomer!.key,
        )!.placement.slotIndex,
      ).toBe(slots.get(newcomer!.key));
      // Once the copy fades, the newcomer moves in beside its crew.
      expect(slotsOf(all, after).get(newcomer!.key)).toBe(1);
    });
  });

  it("sends nobody onto a spot a walker's copy stands on, but lets it walk back there", () => {
    const [sitterA, sitterB, leaver, newcomer] = [
      character(),
      character(),
      character({ status: "ready", unread: true }),
      character(),
    ];
    const desk = (slotIndex: number): Placement => ({
      area: "desks",
      slotIndex,
      position: [slotIndex, 0, 0],
      facing: 0,
      entry: "a",
    });
    const previous = new Map<string, Placement>([
      [sitterA.key, desk(0)],
      [sitterB.key, desk(1)],
      [leaver.key, { area: "beach", slotIndex: 0, position: [10, 0, 10], facing: 0, entry: "c" }],
    ]);
    const copies = new Map<string, Vec3>([[leaver.key, [2, 0, 0]]]);
    const slotOf = (facts: CharacterFacts[], key: string) =>
      resolveWorld({ facts, definition: testWorld, previous, ghosts: copies }).find(
        (c) => c.facts.key === key,
      )!.placement.slotIndex;
    // The only free desk holds the leaver's copy: the newcomer queues instead.
    expect(slotOf([sitterA, sitterB, leaver, newcomer], newcomer.key)).toBe(3);
    // Turning back to work, the leaver goes back to the desk its copy stands on.
    const back = { ...leaver, status: "working" as const, unread: false };
    expect(slotOf([sitterA, sitterB, back, newcomer], back.key)).toBe(2);
  });

  it("keeps a kid off the spot by its parent where another kid's copy stands", () => {
    const parent = character();
    const [gone, kid] = [
      character({ kid: true, parentKey: parent.key, status: "ready", unread: true }),
      character({ kid: true, parentKey: parent.key }),
    ];
    const parentSpot = resolve([parent]).get(parent.key)!.placement;
    const spot: Vec3 = [parentSpot.position[0], 0, parentSpot.position[2] + 1];
    const previous = new Map([[parent.key, parentSpot]]);
    const kidSlot = (facts: CharacterFacts[], ghosts: Map<string, Vec3>) =>
      resolveWorld({ facts, definition: testWorld, previous, ghosts }).find(
        (c) => c.facts.key === kid.key,
      )!.placement.slotIndex;
    expect(kidSlot([parent, gone, kid], new Map([[gone.key, spot]]))).toBe(1);
    expect(kidSlot([parent, gone, kid], new Map())).toBe(0);
  });

  it("anchors a kid beside its parent's spot", () => {
    const parent = character();
    const kid = character({ kid: true, parentKey: parent.key });
    const world = resolve([kid, parent]);
    const parentSpot = world.get(parent.key)!.placement;
    expect(world.get(kid.key)!.placement).toMatchObject({
      area: "kidDesks",
      entry: parentSpot.entry,
      position: [parentSpot.position[0], 0, parentSpot.position[2] + 1],
    });
  });

  it("turns a kid's spot with its parent, so offsets stay around the parent's pile", () => {
    const facingEast: WorldDefinition = {
      ...testWorld,
      areas: {
        ...testWorld.areas,
        desks: {
          ...(testWorld.areas.desks as FixedArea),
          slots: [{ position: [0, 0, 0], facing: Math.PI / 2 }],
        },
        kidDesks: {
          kind: "anchored",
          anchor: "parent",
          offsets: [{ position: [0.5, 0, 1], facing: Math.PI }],
        },
      },
    };
    const parent = character();
    const kid = character({ kid: true, parentKey: parent.key });
    const placed = resolveWorld({
      facts: [parent, kid],
      definition: facingEast,
      previous: new Map(),
    });
    const kidSpot = placed.find((c) => c.facts.key === kid.key)!.placement;
    // Ahead of an east-facing parent is +x; its right-hand side is -z.
    expect(kidSpot.position[0]).toBeCloseTo(1);
    expect(kidSpot.position[2]).toBeCloseTo(-0.5);
    expect(kidSpot.facing).toBeCloseTo(Math.PI * 1.5);
  });

  it("sends a character to the fallback when its anchored area has no parent", () => {
    const orphan = character({ kid: true, parentKey: "env:missing" });
    const placed = resolve([orphan]).get(orphan.key)!;
    expect(placed.intent).toEqual(testWorld.fallback);
    expect(placed.placement.area).toBe("beach");
  });
});

describe("gateBeats", () => {
  it("advances a beat at most once per dwell, only when work moved on", () => {
    const worker = character({ beat: 10 });
    const at = (beat: number, now: number, previous: BeatGate) =>
      gateBeats({ facts: [{ ...worker, beat }], previous, now, dwellMs: 1000, quietMs: 60_000 });
    const start = at(10, 0, EMPTY_BEAT_GATE);
    expect(start.facts[0]!.beat).toBe(0);
    const tooSoon = at(11, 500, start.gate);
    expect(tooSoon.facts[0]!.beat).toBe(0);
    const later = at(12, 1500, tooSoon.gate);
    expect(later.facts[0]!.beat).toBe(1);
    const idle = at(12, 5000, later.gate);
    expect(idle.facts[0]!.beat).toBe(1);
  });

  it("marks a thread quiet once its work stops changing for a while, and not before", () => {
    const worker = character({ beat: 1 });
    const at = (beat: number, now: number, previous: BeatGate) =>
      gateBeats({ facts: [{ ...worker, beat }], previous, now, dwellMs: 1000, quietMs: 10_000 })
        .facts[0]!.quiet;
    const start = gateBeats({
      facts: [worker],
      previous: EMPTY_BEAT_GATE,
      now: 0,
      dwellMs: 1000,
      quietMs: 10_000,
    });
    expect(at(1, 9_000, start.gate)).toBe(false);
    expect(at(1, 10_000, start.gate)).toBe(true);
    // New work even within the dwell counts as output.
    const busy = gateBeats({
      facts: [{ ...worker, beat: 2 }],
      previous: start.gate,
      now: 9_500,
      dwellMs: 20_000,
      quietMs: 10_000,
    });
    expect(at(2, 15_000, busy.gate)).toBe(false);
  });
});

describe("resolveArchipelago", () => {
  const archipelago = (
    facts: CharacterFacts[],
    projectOrder: string[],
    previous = EMPTY_ARCHIPELAGO_MEMORY,
  ) =>
    resolveArchipelago({
      facts,
      definition: testWorld,
      projectOrder,
      hueCount: 3,
      hatCount: 3,
      previous,
    });
  const cells = (result: ReturnType<typeof archipelago>) =>
    Object.fromEntries(result.islands.map((island) => [island.key, island.cell]));

  it("gives each project its own island, in project order", () => {
    const result = archipelago(
      [character({ projectKey: "b" }), character({ projectKey: "a" })],
      ["a", "b"],
    );
    expect(cells(result)).toEqual({ a: 0, b: 1 });
    // A 10 by 6 island reaches sqrt(34) from its middle; with a gap of 2 the
    // neighbour sits 2 * sqrt(34) + 2 away along the screen's "right".
    const [first, second] = result.islands.map((island) => island.offset);
    expect(first).toEqual([0, 0, 0]);
    expect(Math.hypot(second![0], second![2])).toBeCloseTo(2 * Math.sqrt(34) + 2);
    expect(second![0]).toBeCloseTo(-second![2]);
  });

  it("keeps islands in place when another project leaves or arrives", () => {
    const a = character({ projectKey: "a" });
    const b = character({ projectKey: "b" });
    const c = character({ projectKey: "c" });
    const first = archipelago([a, b, c], ["a", "b", "c"]);
    // With its last thread archived, a project keeps its island, empty.
    const emptyA = archipelago([b, c], ["a", "b", "c"], first.memory);
    expect(cells(emptyA)).toEqual({ a: 0, b: 1, c: 2 });
    expect(emptyA.islands.find((island) => island.key === "a")!.characters).toEqual([]);
    const withoutA = archipelago([b, c], ["b", "c"], emptyA.memory);
    expect(cells(withoutA)).toEqual({ b: 1, c: 2 });
    const newcomer = archipelago(
      [b, c, character({ projectKey: "d" })],
      ["b", "c", "d"],
      withoutA.memory,
    );
    expect(cells(newcomer)).toEqual({ b: 1, c: 2, d: 0 });
  });

  it("ripples an island only while someone on it waits on you", () => {
    const asking = character({ projectKey: "a", status: "approval" });
    const quiet = character({ projectKey: "b" });
    const rippling = (facts: CharacterFacts[]) =>
      archipelago(facts, ["a", "b"]).islands.map((island) => island.ripple);

    expect(rippling([asking, quiet])).toEqual([true, false]);
    // Stops as soon as the answer comes in.
    expect(rippling([{ ...asking, status: "working" }, quiet])).toEqual([false, false]);
  });

  it("gives each family on an island its own colour, kids sharing their parent's", () => {
    const parent = character({ projectKey: "a", lookSeed: "p" });
    const kid = character({ projectKey: "a", lookSeed: "p", kid: true, parentKey: parent.key });
    const other = character({ projectKey: "a", lookSeed: "q" });
    const third = character({ projectKey: "a", lookSeed: "r" });
    const [island] = archipelago([parent, kid, other, third], ["a"]).islands;
    expect(island!.hues.size).toBe(3);
    expect(new Set(island!.hues.values()).size).toBe(3);
  });

  it("keeps a family's colour when another family leaves or arrives", () => {
    const families = ["p", "q", "r"].map((seed) => character({ projectKey: "a", lookSeed: seed }));
    const first = archipelago(families, ["a"]);
    const later = archipelago(
      [families[1]!, character({ projectKey: "a", lookSeed: "s" })],
      ["a"],
      first.memory,
    );
    expect(later.islands[0]!.hues.get("q")).toBe(first.islands[0]!.hues.get("q"));
  });

  it("dresses a family in the colour picked for it, and suggests a free one", () => {
    const families = ["p", "q"].map((seed) => character({ projectKey: "a", lookSeed: seed }));
    const auto = archipelago(families, ["a"]).islands[0]!;
    const picked = (auto.hues.get("p")! + 1) % 3;
    const [island] = resolveArchipelago({
      facts: families,
      definition: testWorld,
      projectOrder: ["a"],
      hueCount: 3,
      hatCount: 3,
      chosenHues: { p: picked },
      previous: EMPTY_ARCHIPELAGO_MEMORY,
    }).islands;
    expect(island!.hues.get("p")).toBe(picked);
    expect(island!.hues.get("q")).not.toBe(picked);
    expect(suggestHue(island!, 3)).toBe(3 - picked - island!.hues.get("q")!);
  });

  it("gives agents sharing a worktree the same hat, and none in the project checkout", () => {
    const first = character({ projectKey: "a", worktreePath: "/wt/one" });
    const second = character({ projectKey: "a", worktreePath: "/wt/one" });
    const other = character({ projectKey: "a", worktreePath: "/wt/two" });
    const local = character({ projectKey: "a" });
    const [island] = archipelago([first, second, other, local], ["a"]).islands;
    expect([...island!.hats.keys()].toSorted()).toEqual(["/wt/one", "/wt/two"]);
    expect(island!.hats.get("/wt/one")).not.toBe(island!.hats.get("/wt/two"));
  });

  it("gives no hats on the mainland, where each agent has a folder of its own", () => {
    const { islands, memory } = resolveArchipelago({
      facts: [
        character({ projectKey: "home", worktreePath: "/scratch/one" }),
        character({ projectKey: "a", worktreePath: "/wt/one" }),
      ],
      definition: testWorld,
      projectOrder: ["home", "a"],
      hueCount: 3,
      hatCount: 3,
      mainland: new Set(["home"]),
      previous: EMPTY_ARCHIPELAGO_MEMORY,
    });
    const hatsOf = (key: string) => [...islands.find((island) => island.key === key)!.hats.keys()];
    expect(hatsOf("home")).toEqual([]);
    expect(hatsOf("a")).toEqual(["/wt/one"]);
    expect(memory.hats.has("/scratch/one")).toBe(false);
  });

  it("never overlaps two islands, whatever their sizes or where they sit in their slots", () => {
    const { gap } = testWorld.archipelago;
    for (const [columns, wander] of [
      [1, 0],
      [3, 0],
      [12, 0],
      [1, 3],
      [3, 3],
      [12, 3],
    ] as const) {
      const islands = Array.from({ length: 12 }, (_, cell) => ({
        cell,
        radius: 2 + (cell % 4),
        key: `project-${cell}`,
      }));
      const offsets = islandOffsets({ islands, gap, columns, wander });
      for (const [i, a] of offsets.entries()) {
        for (const [j, b] of offsets.entries()) {
          if (j <= i) continue;
          expect(Math.hypot(a[0] - b[0], a[2] - b[2])).toBeGreaterThanOrEqual(
            islands[i]!.radius + islands[j]!.radius + gap - 1e-9,
          );
        }
      }
    }
  });

  it("sets each island somewhere in its slot, the same spot every time", () => {
    const islands = Array.from({ length: 4 }, (_, cell) => ({ cell, radius: 5, key: `p${cell}` }));
    const layout = () => islandOffsets({ islands, gap: 2, columns: 1, wander: 3 });
    // One column down the screen: x - z runs right, so a ruled column would share it.
    const rights = layout().map(([x, , z]) => x - z);
    expect(new Set(rights.map((right) => right.toFixed(3))).size).toBe(islands.length);
    expect(Math.max(...rights.map(Math.abs)) / Math.SQRT2).toBeLessThanOrEqual(3);
    expect(layout()).toEqual(layout());
  });

  it("lays each island out at its own size", () => {
    const desks = testWorld.areas.desks as FixedArea;
    const small: WorldDefinition = {
      ...testWorld,
      areas: { ...testWorld.areas, desks: { ...desks, slotProp: "rockPile" } },
    };
    const big: WorldDefinition = {
      ...small,
      terrain: [{ shape: "box", kind: "grass", center: [5, 0], size: [20, 12] }],
      areas: {
        ...small.areas,
        desks: {
          ...desks,
          slotProp: "rockPile",
          slots: [0, 1, 2, 3, 4].map((x) => ({ position: [x, 0, 0] as const, facing: 0 })),
        },
      },
    };
    // Project b fills every desk on the small island, so it takes the big one.
    const result = resolveArchipelago({
      facts: [
        character({ projectKey: "a" }),
        ...[1, 2, 3].map(() => character({ projectKey: "b" })),
      ],
      definition: small,
      sizes: [small, big],
      projectOrder: ["a", "b"],
      hueCount: 3,
      hatCount: 3,
      previous: EMPTY_ARCHIPELAGO_MEMORY,
    });
    const [a, b] = result.islands;
    expect(a!.definition).toBe(small);
    expect(b!.definition).toBe(big);
    expect(Math.hypot(b!.offset[0] - a!.offset[0], b!.offset[2] - a!.offset[2])).toBeCloseTo(
      islandRadius(small) + islandRadius(big) + testWorld.archipelago.gap,
    );
  });

  it("grows an island once its piles or towels fill up, and shrinks it once a smaller one has room", () => {
    const sizeOf = (facts: CharacterFacts[]) =>
      islandWorlds.indexOf(fittingSize(islandWorlds, facts));
    const miners = (count: number) => Array.from({ length: count }, () => character());
    const resters = (count: number) =>
      Array.from({ length: count }, () => character({ status: "ready" }));
    const [smallest, middle] = ISLAND_SIZES;
    expect(sizeOf([])).toBe(0);
    expect(sizeOf(miners(smallest!.piles - 1))).toBe(0);
    expect(sizeOf(miners(smallest!.piles))).toBe(1);
    expect(sizeOf(resters(smallest!.restSpots))).toBe(1);
    expect(sizeOf(miners(middle!.piles))).toBe(2);
    // Past the biggest size, it stays the biggest.
    expect(sizeOf(miners(100))).toBe(islandWorlds.length - 1);
  });

  it("pins the mainland left of the grid, whatever the arrangement", () => {
    const onScreen = (offset: readonly [number, number, number]) =>
      [Math.round(offset[0] - offset[2]), Math.round(offset[0] + offset[2])] as const;
    const facts = ["home", "a", "b"].map((projectKey) => character({ projectKey }));
    const layout = (columns: number, previous = EMPTY_ARCHIPELAGO_MEMORY) =>
      resolveArchipelago({
        facts,
        definition: testWorld,
        projectOrder: ["home", "a", "b"],
        hueCount: 3,
        hatCount: 3,
        columns,
        mainland: new Set(["home"]),
        previous,
      });
    for (const columns of [1, 2]) {
      const result = layout(columns);
      const at = Object.fromEntries(
        result.islands.map((island) => [island.key, onScreen(island.offset)]),
      );
      // The grid starts at the origin as if the mainland were not there.
      expect(at.a).toEqual([0, 0]);
      // The mainland sits a gap left of the first column.
      const reach = Math.sqrt(34);
      expect(at.home![0]).toEqual(
        Math.round(-(Math.SQRT2 * (2 * reach + testWorld.archipelago.gap))),
      );
      expect(result.islands.find((island) => island.key === "home")!.cell).toBe(-1);
      // A mainland key never takes a grid cell, even one remembered from before.
      const again = layout(columns, {
        ...result.memory,
        cells: new Map([["home", 0]]),
      });
      expect(Object.fromEntries(again.islands.map((island) => [island.key, island.cell]))).toEqual({
        home: -1,
        a: 0,
        b: 1,
      });
    }
  });

  it("centres the mainland on the rows", () => {
    const downOf = (keys: string[]) => {
      const home = resolveArchipelago({
        facts: keys.map((projectKey) => character({ projectKey })),
        definition: testWorld,
        projectOrder: keys,
        hueCount: 3,
        hatCount: 3,
        columns: 1,
        mainland: new Set(["home"]),
        previous: EMPTY_ARCHIPELAGO_MEMORY,
      }).islands.find((island) => island.key === "home")!;
      return (home.offset[0] + home.offset[2]) / Math.SQRT2;
    };
    const step = 2 * Math.sqrt(34) + testWorld.archipelago.gap;
    expect(downOf(["home", "a"])).toBeCloseTo(0);
    expect(downOf(["home", "a", "b"])).toBeCloseTo(step / 2);
    expect(downOf(["home", "a", "b", "c"])).toBeCloseTo(step);
  });

  it("lines islands up down the screen, along it, or in a square grid", () => {
    // The camera looks down the (1, 1) diagonal: x - z runs right, x + z runs down.
    const onScreen = (arrangement: IslandArrangement, count: number) =>
      Array.from({ length: count }, (_, cell) => {
        const [x, , z] = islandOffsets({
          islands: Array.from({ length: count }, (_, index) => ({ cell: index, radius: 5 })),
          gap: testWorld.archipelago.gap,
          columns: arrangementColumns(arrangement, count),
        })[cell]!;
        return [Math.round(x - z), Math.round(x + z)] as const;
      });
    const column = onScreen("column", 3);
    expect(new Set(column.map(([right]) => right)).size).toBe(1);
    expect(new Set(column.map(([, down]) => down)).size).toBe(3);
    const row = onScreen("row", 3);
    expect(new Set(row.map(([right]) => right)).size).toBe(3);
    expect(new Set(row.map(([, down]) => down)).size).toBe(1);
    const grid = onScreen("grid", 5);
    expect(new Set(grid.map(([right]) => right)).size).toBe(3);
    expect(new Set(grid.map(([, down]) => down)).size).toBe(2);
  });
});

describe("planRoute", () => {
  const pile = { x: 5, z: 0, radius: 0.65 };

  it("walks straight when nothing is in the way", () => {
    expect(planRoute({ from: [0, 0, 0], to: [10, 0, 0], obstacles: [] })).toEqual([[10, 0, 0]]);
  });

  it("steps around an obstacle on the side it is already passing", () => {
    const route = planRoute({ from: [0, 0, 0.3], to: [10, 0, 0.3], obstacles: [pile] });
    expect(route).toHaveLength(2);
    const [detour, end] = route;
    expect(end).toEqual([10, 0, 0.3]);
    // Past the pile's edge plus room to spare, on the +z side the line was on.
    expect(detour![2]).toBeGreaterThan(pile.radius);
    expect(Math.hypot(detour![0] - pile.x, detour![2] - pile.z)).toBeGreaterThan(pile.radius + 0.4);
  });

  it("walks right up to an obstacle at either end", () => {
    // Mining a pile means standing next to it.
    expect(planRoute({ from: [0, 0, 0], to: [4, 0, 0], obstacles: [pile] })).toEqual([[4, 0, 0]]);
  });
});

describe("validateWorldDefinition", () => {
  it("accepts the island at every size", () => {
    for (const island of islandWorlds) expect(validateWorldDefinition(island)).toEqual([]);
  });

  it("gives every island size its rock piles, beach spots and pier seats", () => {
    const counts = islandWorlds.map((island) => {
      const { mine, beach } = island.areas as Record<string, FixedArea>;
      const fishing = beach!.spillover!.filter((slot) => slot.fishing === true).length;
      return { piles: mine!.slots.length, restSpots: beach!.slots.length, fishing };
    });
    expect(counts).toEqual(ISLAND_SIZES.map((size) => ({ ...size, fishing: 4 })));
  });

  it("names broken references and disconnected areas", () => {
    const broken: WorldDefinition = {
      ...testWorld,
      areas: {
        ...testWorld.areas,
        island: { kind: "fixed", entry: "lonely", slots: [{ position: [0, 0, 0], facing: 0 }] },
      },
      roads: { ...testWorld.roads, nodes: { ...testWorld.roads.nodes, lonely: [99, 0, 99] } },
      rules: [{ when: {}, go: "nowhere", do: "dance" }],
    };
    expect(validateWorldDefinition(broken)).toEqual([
      'Rule 1 goes to unknown area "nowhere".',
      'Rule 1 uses unknown activity "dance".',
      'Road node "lonely" is not connected to the rest.',
    ]);
  });
});
