const activeStreams = new Set<symbol>();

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
