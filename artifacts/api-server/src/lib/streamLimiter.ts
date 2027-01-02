const activeStreams = new Set<symbol>();

interface StreamResponseEvents {
  destroyed: boolean;
  writableEnded: boolean;
  once(event: "close", listener: () => void): unknown;
  off(event: "close", listener: () => void): unknown;
}

export function abortOnStreamClientDisconnect(
  response: StreamResponseEvents,
  controller: AbortController,
): { disconnected: () => boolean; cleanup: () => void } {
  let disconnected = false;
  const onClose = () => {
    if (response.writableEnded) return;
    disconnected = true;
    if (!controller.signal.aborted) {
      controller.abort(new Error("Playback client disconnected."));
    }
  };
  response.once("close", onClose);
  if (response.destroyed) onClose();
  return {
    disconnected: () => disconnected,
    cleanup: () => { response.off("close", onClose); },
  };
}

export function reserveStreamSlot(): symbol | null {
  const maximum = Number(process.env.MAX_CONCURRENT_STREAMS || 4);
  if (!Number.isSafeInteger(maximum) || maximum < 1) return null;
  if (activeStreams.size >= maximum) return null;
  const token = Symbol("active-stream");
  activeStreams.add(token);
  return token;
}

export function releaseStreamSlot(token: symbol): void {
  activeStreams.delete(token);
}
