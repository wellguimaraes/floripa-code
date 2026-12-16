import { CALM_HOST_PRESSURE, type HostPressure, type ServerConfig } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Option from "effect/Option";

import {
  applyServerConfigProjection,
  withoutEnvironmentThemes,
  type ServerConfigProjection,
} from "./serverConfigProjection.ts";

const config = (hostPressureCapability: boolean) =>
  ({
    environment: { capabilities: { hostPressure: hostPressureCapability } },
    keybindings: [],
    issues: [],
    providers: [],
  }) as unknown as ServerConfig;

const severe: HostPressure = { ...CALM_HOST_PRESSURE, memory: "severe" };
const pressureEvent = (payload: HostPressure) =>
  ({ version: 1, type: "hostPressureUpdated", payload }) as const;
const snapshot = (value: ServerConfig) =>
  ({ version: 1, type: "snapshot", config: value }) as const;

const live = (value: ServerConfig): Option.Option<ServerConfigProjection> =>
  applyServerConfigProjection(Option.none(), snapshot(value));

describe("host pressure in the server config projection", () => {
  it("holds pressure while it lasts and drops it once the machine is calm", () => {
    const warned = applyServerConfigProjection(live(config(true)), pressureEvent(severe));
    expect(Option.getOrThrow(warned).config.hostPressure).toEqual(severe);
    const calm = applyServerConfigProjection(warned, pressureEvent(CALM_HOST_PRESSURE));
    expect(Option.getOrThrow(calm).config).not.toHaveProperty("hostPressure");
  });

  it("keeps pressure across a reconnect only to a server that can end it", () => {
    const warned = applyServerConfigProjection(live(config(true)), pressureEvent(severe));
    const reconnected = (capable: boolean) =>
      Option.getOrThrow(applyServerConfigProjection(warned, snapshot(config(capable)))).config
        .hostPressure;
    expect(reconnected(true)).toEqual(severe);
    expect(reconnected(false)).toBeUndefined();
  });

  it("never caches live pressure", () => {
    expect(withoutEnvironmentThemes({ ...config(true), hostPressure: severe })).not.toHaveProperty(
      "hostPressure",
    );
  });
});
