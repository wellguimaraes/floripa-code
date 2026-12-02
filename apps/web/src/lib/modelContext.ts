import {
  type ComposerContextId,
  ModelContextRecord,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import {
  collectComposerContextReferences,
  formatComposerContextReference,
  sanitizeComposerContextLabel,
} from "@t3tools/shared/composerContextReferences";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * A model chip's id carries its selection (`model_` + base64url of `instanceId/model`), so the
 * record behind it is rebuilt from the text wherever the chip goes: no draft keeps it, and a
 * pasted or restored chip still means the same model. Instance ids are slugs, so the first `/`
 * splits the pair even when a model slug has slashes of its own.
 */
const MODEL_CONTEXT_ID_PREFIX = "model_";
const CONTEXT_ID_MAX_CHARS = 128;

const decodeModelContextRecord = Schema.decodeUnknownOption(ModelContextRecord);

function toBase64Url(text: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(encoded: string): string | null {
  try {
    const binary = atob(encoded.replace(/-/g, "+").replace(/_/g, "/"));
    return new TextDecoder("utf-8", { fatal: true }).decode(
      Uint8Array.from(binary, (char) => char.charCodeAt(0)),
    );
  } catch {
    return null;
  }
}

/** The chip for one model; null when the selection is too long to fit a context id. */
export function modelContextRecord(
  selection: { readonly instanceId: ProviderInstanceId; readonly model: string },
  label: string,
): ModelContextRecord | null {
  const contextId = `${MODEL_CONTEXT_ID_PREFIX}${toBase64Url(`${selection.instanceId}/${selection.model}`)}`;
  if (contextId.length > CONTEXT_ID_MAX_CHARS) return null;
  return modelContextRecordFromId(contextId, label);
}

/** The record a model chip stands for, or null when its id does not name a selection. */
export function modelContextRecordFromId(
  contextId: string,
  label: string,
): ModelContextRecord | null {
  if (!contextId.startsWith(MODEL_CONTEXT_ID_PREFIX)) return null;
  const decoded = fromBase64Url(contextId.slice(MODEL_CONTEXT_ID_PREFIX.length));
  const split = decoded?.indexOf("/") ?? -1;
  if (decoded == null || split <= 0) return null;
  return Option.getOrNull(
    decodeModelContextRecord({
      version: 1,
      kind: "model",
      contextId: contextId as ComposerContextId,
      label: sanitizeComposerContextLabel(label, "model"),
      instanceId: decoded.slice(0, split),
      model: decoded.slice(split + 1),
    }),
  );
}

export function formatModelContextReference(record: ModelContextRecord): string {
  return formatComposerContextReference(record);
}

/** The records behind the model chips in a message, once each, to send with it. */
export function modelContextRecordsInText(text: string): ModelContextRecord[] {
  const records = new Map<string, ModelContextRecord>();
  for (const occurrence of collectComposerContextReferences(text)) {
    if (occurrence.kind !== "model" || records.has(occurrence.contextId)) continue;
    const record = modelContextRecordFromId(occurrence.contextId, occurrence.label);
    if (record !== null) records.set(occurrence.contextId, record);
  }
  return [...records.values()];
}

/**
 * The model a message names when it is nothing but one model chip: sent like that, it
 * switches the thread (or a new agent) to the model instead of reaching the agent.
 */
export function standaloneModelContext(text: string): ModelContextRecord | null {
  const trimmed = text.trim();
  const [only, ...rest] = collectComposerContextReferences(trimmed);
  if (only === undefined || rest.length > 0 || only.kind !== "model") return null;
  if (only.source !== trimmed) return null;
  return modelContextRecordFromId(only.contextId, only.label);
}
