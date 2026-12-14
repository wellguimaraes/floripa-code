// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { afterEach, describe, expect, it } from "@effect/vitest";

import { adoptLegacyFloripaHome, resolveDefaultFloripaHome } from "./floripaHome.ts";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) NodeFS.rmSync(home, { recursive: true, force: true });
});

function makeHome(migration61?: string, runtimePid?: number) {
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "floripa-home-"));
  homes.push(home);
  const legacy = NodePath.join(home, ".t3");
  if (migration61 === undefined) return { home, legacy };
  NodeFS.mkdirSync(NodePath.join(legacy, "userdata"), { recursive: true });
  NodeFS.mkdirSync(NodePath.join(legacy, "worktrees", "repo"), { recursive: true });
  NodeFS.mkdirSync(NodePath.join(legacy, "caches"), { recursive: true });
  const db = new NodeSqlite.DatabaseSync(NodePath.join(legacy, "userdata", "statev2.sqlite"));
  db.exec("CREATE TABLE effect_sql_migrations (migration_id INTEGER, name TEXT)");
  db.prepare("INSERT INTO effect_sql_migrations VALUES (61, ?)").run(migration61);
  db.close();
  if (runtimePid !== undefined) {
    NodeFS.writeFileSync(
      NodePath.join(legacy, "userdata", "server-runtime.json"),
      JSON.stringify({ pid: runtimePid }),
    );
  }
  return { home, legacy };
}

describe("adoptLegacyFloripaHome", () => {
  it("moves Floripa Code's data out of ~/.t3 and leaves worktrees in place", () => {
    const { home, legacy } = makeHome("ThreadEmbeddings");
    const next = NodePath.join(home, ".floripacode");

    expect(resolveDefaultFloripaHome(home)).toBe(legacy);
    expect(adoptLegacyFloripaHome(home)).toBe(next);
    expect(NodeFS.existsSync(NodePath.join(next, "userdata", "statev2.sqlite"))).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(next, "caches"))).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(legacy, "userdata"))).toBe(false);
    expect(NodeFS.existsSync(NodePath.join(legacy, "worktrees", "repo"))).toBe(true);
    expect(resolveDefaultFloripaHome(home)).toBe(next);
    expect(adoptLegacyFloripaHome(home)).toBe(next);
  });

  it("leaves a T3 Code database alone", () => {
    const { home, legacy } = makeHome("PullRequestReviewGuides");

    expect(adoptLegacyFloripaHome(home)).toBe(NodePath.join(home, ".floripacode"));
    expect(NodeFS.existsSync(NodePath.join(legacy, "userdata", "statev2.sqlite"))).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(home, ".floripacode"))).toBe(false);
  });

  it("keeps using ~/.t3 while a server is running from it", () => {
    const { home, legacy } = makeHome("ThreadEmbeddings", process.ppid);

    expect(adoptLegacyFloripaHome(home)).toBe(legacy);
    expect(NodeFS.existsSync(NodePath.join(legacy, "userdata", "statev2.sqlite"))).toBe(true);
  });

  it("defaults to ~/.floripacode on a fresh machine", () => {
    const { home } = makeHome();

    expect(adoptLegacyFloripaHome(home)).toBe(NodePath.join(home, ".floripacode"));
  });
});
