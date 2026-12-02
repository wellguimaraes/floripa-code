import { ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  formatModelContextReference,
  modelContextRecord,
  modelContextRecordsInText,
  standaloneModelContext,
} from "./modelContext";

const opencode = ProviderInstanceId.make("opencode_work");

describe("model context chips", () => {
  it("round-trips a selection whose slug has dots and slashes", () => {
    const record = modelContextRecord(
      { instanceId: opencode, model: "anthropic/claude-sonnet-4.5" },
      "Claude Sonnet 4.5",
    );
    expect(record).not.toBeNull();
    const [parsed] = modelContextRecordsInText(`ask ${formatModelContextReference(record!)} now`);
    expect(parsed).toMatchObject({
      kind: "model",
      instanceId: "opencode_work",
      model: "anthropic/claude-sonnet-4.5",
      label: "Claude Sonnet 4.5",
    });
  });

  it("refuses a selection too long for a context id", () => {
    expect(modelContextRecord({ instanceId: opencode, model: "m".repeat(120) }, "Long")).toBeNull();
  });

  it("sends each model once and ignores chips that name no selection", () => {
    const chip = formatModelContextReference(
      modelContextRecord({ instanceId: opencode, model: "gpt-6" }, "GPT-6")!,
    );
    const forged = "[Fake](t3-context://v1/model/model_bm90LWEtcGFpcg)";
    expect(modelContextRecordsInText(`${chip} and ${chip} and ${forged}`)).toHaveLength(1);
  });

  it("treats only a lone model chip as a switch", () => {
    const chip = formatModelContextReference(
      modelContextRecord({ instanceId: opencode, model: "gpt-6" }, "GPT-6")!,
    );
    expect(standaloneModelContext(`  ${chip} `)?.model).toBe("gpt-6");
    expect(standaloneModelContext(`review this with ${chip}`)).toBeNull();
    expect(standaloneModelContext(`${chip} ${chip}`)).toBeNull();
  });
});
