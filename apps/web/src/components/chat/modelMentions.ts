import type { ModelContextRecord } from "@t3tools/contracts";
import type { UnifiedSettings } from "@t3tools/contracts/settings";

import { modelContextRecord } from "../../lib/modelContext";
import { getAppModelOptionsForInstance } from "../../modelSelection";
import type { ProviderInstanceEntry } from "../../providerInstances";

/** A model offered under `$`: picking it leaves a model chip (see `lib/modelContext`). */
export interface ModelMentionItem {
  readonly id: string;
  readonly type: "model";
  readonly record: ModelContextRecord;
  readonly entry: ProviderInstanceEntry;
  readonly label: string;
  readonly description: string;
}

const MAX_MODEL_MENTIONS = 8;

/**
 * The models a `$` query names, from every usable provider instance. Nothing until a letter
 * is typed: a bare `$` lists skills, and every model of every provider would bury them.
 */
export function searchModelMentions(input: {
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly settings: UnifiedSettings;
  readonly query: string;
}): ModelMentionItem[] {
  const query = input.query.trim().toLowerCase();
  if (query === "") return [];
  const ranked: Array<{ readonly item: ModelMentionItem; readonly rank: number }> = [];
  for (const entry of input.entries) {
    if (!entry.enabled || !entry.isAvailable) continue;
    for (const option of getAppModelOptionsForInstance(input.settings, entry, null)) {
      if (option.isUnavailable) continue;
      const words = [option.name, option.shortName, option.slug, ...(option.aliases ?? [])]
        .filter((word): word is string => word !== undefined)
        .map((word) => word.toLowerCase());
      const haystack = `${words.join(" ")} ${entry.displayName.toLowerCase()}`;
      if (!haystack.includes(query)) continue;
      // Several accounts of one provider would show the same model name twice.
      const label = entry.isDefault ? option.name : `${option.name} · ${entry.displayName}`;
      const record = modelContextRecord(
        { instanceId: entry.instanceId, model: option.slug },
        label,
      );
      if (record === null) continue;
      ranked.push({
        item: {
          id: `model:${entry.instanceId}:${option.slug}`,
          type: "model",
          record,
          entry,
          label,
          description: entry.displayName,
        },
        rank: words.some((word) => word.startsWith(query))
          ? 0
          : haystack.split(/[\s/._-]+/).some((word) => word.startsWith(query))
            ? 1
            : 2,
      });
    }
  }
  return ranked
    .toSorted((left, right) => left.rank - right.rank)
    .slice(0, MAX_MODEL_MENTIONS)
    .map(({ item }) => item);
}
