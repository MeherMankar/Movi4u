export function getAutoScanCandidates(channels, jobs) {
  const activeChannelIds = new Set(
    jobs
      .filter((job) => job.status === "queued" || job.status === "running")
      .map((job) => String(job.channelId)),
  );

  return channels.filter((channel) =>
    channel.id &&
    channel.enabled === true &&
    channel.indexingEnabled !== false &&
    !activeChannelIds.has(String(channel.id)),
  );
}

export function createAutoScanJob(channel) {
  const checkpoint = channel.lastProcessedMessageId || null;
  return {
    channelId: String(channel.id),
    jobType: "sync",
    status: "queued",
    currentMessageId: checkpoint,
    lastProcessedMessageId: checkpoint,
    totalProcessedMessages: 0,
    discoveredMediaCount: 0,
    duplicateCount: 0,
    failedCount: 0,
  };
}
