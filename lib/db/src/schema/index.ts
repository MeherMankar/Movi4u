import { z } from "zod";

export const mediaItemSchema = z.object({
  tmdbId: z.number().int().positive().optional(),
  mediaType: z.enum(["movie", "tv", "anime"]),
  title: z.string().min(1).max(300),
  releaseYear: z.number().int().optional(),
  posterPath: z.string().nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).default({}),
  createdAt: z.date().default(() => new Date()),
  updatedAt: z.date().default(() => new Date()),
});

export const mediaSourceSchema = z.object({
  mediaId: z.string().min(1),
  provider: z.enum(["telegram", "direct", "torrent"]),
  sourceType: z.string().min(1),
  sourceReference: z.string().min(1),
  telegramFileId: z.string().nullable().optional(),
  originUrl: z.string().nullable().optional(),       // original bypass page URL for auto-refresh
  originalFilename: z.string().nullable().optional(),
  quality: z.string().nullable().optional(),
  language: z.string().nullable().optional(),
  tags: z.array(z.string()).optional(),
  container: z.string().nullable().optional(),
  mimeType: z.string().nullable().optional(),
  status: z.enum(["available", "expired", "unsupported", "unavailable", "unauthorized", "unknown"]).default("unknown"),
  supportsRange: z.boolean().default(false),
  supportsStreaming: z.boolean().nullable().optional(),
  lastCheckedAt: z.date().nullable().optional(),
  expiresAt: z.date().nullable().optional(),
  createdAt: z.date().default(() => new Date()),
  updatedAt: z.date().default(() => new Date()),
});

export const telegramChannelSchema = z.object({
  telegramChatId: z.string().min(1),
  title: z.string().min(1),
  channelType: z.enum(["channel", "group", "supergroup"]),
  indexingEnabled: z.boolean().default(true),
  lastProcessedMessageId: z.number().int().positive().nullable().optional(),
  lastSyncedAt: z.date().nullable().optional(),
  createdAt: z.date().default(() => new Date()),
});

export const telegramMediaSchema = z.object({
  sourceId: z.string().nullable().optional(),
  telegramChatId: z.string().min(1),
  telegramMessageId: z.number().int().positive(),
  fileReference: z.string().min(1),
  fileUniqueId: z.string().nullable().optional(),
  fileSize: z.number().int().nonnegative().nullable().optional(),
  mimeType: z.string().nullable().optional(),
  originalFilename: z.string().nullable().optional(),
  cleanTitle: z.string().nullable().optional(),
  quality: z.string().nullable().optional(),
  language: z.string().nullable().optional(),
  season: z.number().int().positive().nullable().optional(),
  episode: z.number().int().positive().nullable().optional(),
  part: z.number().int().positive().nullable().optional(),
  semanticKey: z.string().nullable().optional(),
  createdAt: z.date().default(() => new Date()),
});

export const indexingJobSchema = z.object({
  channelId: z.string().min(1),
  status: z.enum(["pending", "running", "completed", "failed", "stopped"]).default("pending"),
  lastProcessedMessageId: z.number().int().positive().nullable().optional(),
  retryCount: z.number().int().nonnegative().default(0),
  startedAt: z.date().nullable().optional(),
  completedAt: z.date().nullable().optional(),
  errorMessage: z.string().nullable().optional(),
});

export const playbackHistorySchema = z.object({
  userId: z.string().min(1),
  mediaId: z.string().min(1),
  episodeId: z.string().default(""),
  playbackPosition: z.number().int().nonnegative().default(0),
  duration: z.number().int().nonnegative().default(0),
  updatedAt: z.date().default(() => new Date()),
});

export type MediaItem = z.infer<typeof mediaItemSchema>;
export type MediaSource = z.infer<typeof mediaSourceSchema>;
export type TelegramChannel = z.infer<typeof telegramChannelSchema>;
export type TelegramMedia = z.infer<typeof telegramMediaSchema>;
export type IndexingJob = z.infer<typeof indexingJobSchema>;
export type PlaybackHistory = z.infer<typeof playbackHistorySchema>;
