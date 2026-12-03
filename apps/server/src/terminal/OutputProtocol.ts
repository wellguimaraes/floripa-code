import { type TerminalAttachStreamEvent, type TerminalEvent, WS_METHODS } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { RpcServer } from "effect/rpc";

const MAX_PENDING_CHUNKS = 8;
const MAX_PENDING_BYTES = 64 * 1024;
// Charge an envelope so tiny events cannot bypass the byte budget.
const EVENT_OVERHEAD = 128;
const isFull = (sizes: number[]) =>
  sizes.length >= MAX_PENDING_CHUNKS ||
  sizes.reduce((total, size) => total + size, 0) >= MAX_PENDING_BYTES;

const byteLengthOf = (value: unknown) => (typeof value === "string" ? Buffer.byteLength(value) : 0);

// Charges every variable-size field a terminal event can carry, so the byte
// budget cannot be bypassed by a large payload in an uncharged field.
const eventSize = (event: TerminalEvent | TerminalAttachStreamEvent) =>
  EVENT_OVERHEAD +
  ("threadId" in event ? byteLengthOf(event.threadId) + byteLengthOf(event.terminalId) : 0) +
  (event.type === "output"
    ? byteLengthOf(event.data)
    : event.type === "error"
      ? byteLengthOf(event.message)
      : event.type === "activity"
        ? byteLengthOf(event.label)
        : "snapshot" in event
          ? byteLengthOf(event.snapshot.threadId) +
            byteLengthOf(event.snapshot.terminalId) +
            byteLengthOf(event.snapshot.history) +
            byteLengthOf(event.snapshot.cwd) +
            byteLengthOf(event.snapshot.worktreePath) +
            byteLengthOf(event.snapshot.label)
          : 0);

// Windowed streams carry terminal events, so charge their fields instead of
// serializing every chunk just to measure it.
const chunkSize = (values: ReadonlyArray<unknown>) =>
  values.reduce<number>(
    (total, value) => total + eventSize(value as TerminalEvent | TerminalAttachStreamEvent),
    EVENT_OVERHEAD,
  );

export function withTerminalOutputWindow(
  protocol: RpcServer.Protocol["Service"],
): RpcServer.Protocol["Service"] {
  const windows = new Map<string, number[]>();
  let receive: Parameters<RpcServer.Protocol["Service"]["run"]>[0];
  return {
    ...protocol,
    run: (write) => {
      receive = write;
      return protocol.run((clientId, message) =>
        Effect.suspend(() => {
          if (
            message._tag === "Request" &&
            (message.tag === WS_METHODS.terminalAttach ||
              message.tag === WS_METHODS.terminalObserve ||
              message.tag === WS_METHODS.subscribeTerminalEvents)
          ) {
            const key = `${clientId}:${message.id}`;
            if (!windows.has(key)) windows.set(key, []);
          } else if (message._tag === "Ack") {
            const window = windows.get(`${clientId}:${message.requestId}`);
            if (window) {
              const wasFull = isFull(window);
              window.shift();
              if (!wasFull || isFull(window)) return Effect.void;
            }
          }
          return write(clientId, message);
        }),
      );
    },
    send: (clientId, response, transferables) =>
      Effect.suspend(() => {
        const send = protocol.send(clientId, response, transferables);
        if (response._tag === "Exit") {
          windows.delete(`${clientId}:${response.requestId}`);
        } else if (response._tag === "Chunk") {
          const window = windows.get(`${clientId}:${response.requestId}`);
          if (window) {
            window.push(chunkSize(response.values));
            if (!isFull(window)) {
              return send.pipe(
                Effect.andThen(() =>
                  receive(clientId, {
                    _tag: "Ack",
                    requestId: response.requestId,
                  }),
                ),
              );
            }
          }
        }
        return send;
      }),
  };
}
