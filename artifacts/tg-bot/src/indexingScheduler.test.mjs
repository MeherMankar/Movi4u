import test from "node:test";
import assert from "node:assert/strict";
import {
  createAutoScanJob,
  createFullScanJob,
  getActiveChannelJob,
  getApprovedChannel,
  getAutoScanCandidates,
} from "./indexingScheduler.mjs";

test("automatic scans include only enabled registered channels without active jobs", () => {
  const channels = [
    { id: "approved", enabled: true },
    { id: "legacy-unapproved", indexingEnabled: true },
    { id: "disabled", enabled: false },
    { id: "indexing-disabled", indexingEnabled: false },
    { id: "already-queued" },
  ];
  const jobs = [
    { channelId: "already-queued", status: "queued" },
    { channelId: "completed", status: "completed" },
  ];

  assert.deepEqual(getAutoScanCandidates(channels, jobs), [{ id: "approved", enabled: true }]);
});

test("automatic sync jobs resume from each channel checkpoint", () => {
  assert.deepEqual(createAutoScanJob({ id: "channel-1", lastProcessedMessageId: 42 }), {
    channelId: "channel-1",
    jobType: "sync",
    status: "queued",
    currentMessageId: 42,
    lastProcessedMessageId: 42,
    totalProcessedMessages: 0,
    discoveredMediaCount: 0,
    duplicateCount: 0,
    failedCount: 0,
  });
  assert.equal(createAutoScanJob({ id: "new-channel" }).lastProcessedMessageId, null);
});

test("full imports only target explicitly approved enabled channels", () => {
  const channels = [
    { id: "approved", telegramChatId: "-100123", enabled: true },
    { id: "disabled", telegramChatId: "-100456", enabled: false },
    { id: "unapproved", telegramChatId: "-100789", indexingEnabled: true },
  ];
  assert.equal(getApprovedChannel(channels, -100123)?.id, "approved");
  assert.equal(getApprovedChannel(channels, "-100456"), null);
  assert.equal(getApprovedChannel(channels, "-100789"), null);
  assert.equal(getApprovedChannel(channels, "-100000"), null);
});

test("finds an active job for the requested channel but ignores finished jobs", () => {
  const jobs = [
    { channelId: "channel-1", status: "completed" },
    { channelId: "channel-2", status: "running" },
    { channelId: "channel-1", status: "queued", jobType: "full" },
  ];

  assert.deepEqual(getActiveChannelJob(jobs, "channel-1"), {
    channelId: "channel-1",
    status: "queued",
    jobType: "full",
  });
  assert.equal(getActiveChannelJob(jobs, "channel-3"), null);
});

test("creates a fresh full-scan job for one approved channel", () => {
  assert.deepEqual(createFullScanJob({ id: "channel-1", lastProcessedMessageId: 42 }), {
    channelId: "channel-1",
    jobType: "full",
    status: "queued",
    currentMessageId: null,
    lastProcessedMessageId: null,
    totalProcessedMessages: 0,
    discoveredMediaCount: 0,
    duplicateCount: 0,
    failedCount: 0,
  });
});
