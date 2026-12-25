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

export function getApprovedChannel(channels, telegramChatId) {
  const chatId = String(telegramChatId);
  return channels.find((channel) =>
    channel.id &&
    channel.enabled === true &&
    channel.indexingEnabled !== false &&
    [channel.telegramChannelId, channel.telegramChatId]
      .some((registeredId) => String(registeredId || "") === chatId),
  ) ?? null;
}

export function getActiveChannelJob(jobs, channelId) {
  const id = String(channelId);
  return jobs.find((job) =>
    String(job.channelId) === id &&
    (job.status === "queued" || job.status === "running"),
  ) ?? null;
}

export function createFullScanJob(channel) {
  return {
    channelId: String(channel.id),
    jobType: "full",
    status: "queued",
    currentMessageId: null,
    lastProcessedMessageId: null,
    totalProcessedMessages: 0,
    discoveredMediaCount: 0,
    duplicateCount: 0,
    failedCount: 0,
  };
}
