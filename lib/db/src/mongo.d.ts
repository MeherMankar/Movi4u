import type { Db, MongoClient } from "mongodb";

export interface MongoConnection { client: MongoClient; db: Db }
export interface MongoHealth { connected: boolean }

export function isDuplicateKeyError(error: unknown): boolean;
export function connectMongo(options?: { uri?: string; dbName?: string; serverSelectionTimeoutMS?: number; connectTimeoutMS?: number }): Promise<MongoConnection>;
export function getMongoDb(): Promise<Db>;
export function initializeMongoDatabase(options?: { uri?: string; dbName?: string; serverSelectionTimeoutMS?: number; connectTimeoutMS?: number }): Promise<Db>;
export function getMongoHealth(): Promise<MongoHealth>;
export function disconnectMongo(): Promise<void>;

export function createMediaItem(input: Record<string, unknown>): Promise<Record<string, unknown> | null>;
export function getMediaItemById(id: string): Promise<Record<string, unknown> | null>;
export function getMediaItemByTmdbId(tmdbId: number, mediaType: string): Promise<Record<string, unknown> | null>;
export function upsertMediaItem(input: Record<string, unknown>): Promise<Record<string, unknown> | null>;
export function updateMediaItem(id: string, changes: Record<string, unknown>): Promise<Record<string, unknown> | null>;
export function deleteMediaItem(id: string): Promise<boolean>;
export function createMediaSource(input: Record<string, unknown>): Promise<Record<string, unknown> | null>;
export function getMediaSourceById(id: string): Promise<Record<string, unknown> | null>;
export function getMediaSourcesByMediaId(mediaId: string): Promise<Record<string, unknown>[]>;
export function findMediaSourceByReference(provider: string, sourceReference: string): Promise<Record<string, unknown> | null>;
export function updateMediaSource(id: string, changes: Record<string, unknown>): Promise<Record<string, unknown> | null>;
export function deleteMediaSource(id: string): Promise<boolean>;
export function updateSourceHealth(id: string, health: { status: string; supportsRange?: boolean; mimeType?: string; expiresAt?: string }): Promise<Record<string, unknown> | null>;
export function findExpiredSources(now?: Date): Promise<Record<string, unknown>[]>;
export function registerChannel(input: Record<string, unknown>): Promise<Record<string, unknown> | null>;
export function getChannelById(id: string): Promise<Record<string, unknown> | null>;
export function getAllChannels(): Promise<Record<string, unknown>[]>;
export function updateChannel(id: string, changes: Record<string, unknown>): Promise<Record<string, unknown> | null>;
export function updateChannelCheckpoint(id: string, messageId: number): Promise<Record<string, unknown> | null>;
export function deleteChannel(id: string): Promise<boolean>;
export function createTelegramMedia(input: Record<string, unknown>): Promise<Record<string, unknown> | null>;
export function getTelegramMedia(id: string): Promise<Record<string, unknown> | null>;
export function findByTelegramMessage(chatId: string, messageId: number): Promise<Record<string, unknown> | null>;
export function updateTelegramReference(id: string, fileReference: string): Promise<Record<string, unknown> | null>;
export function createIndexingJob(input: Record<string, unknown>): Promise<Record<string, unknown> | null>;
export function getIndexingJob(id: string): Promise<Record<string, unknown> | null>;
export function updateIndexingJob(id: string, changes: Record<string, unknown>): Promise<Record<string, unknown> | null>;
export function completeIndexingJob(id: string, messageId?: number): Promise<Record<string, unknown> | null>;
export function failIndexingJob(id: string, errorMessage: string): Promise<Record<string, unknown> | null>;
export function cancelIndexingJob(id: string): Promise<Record<string, unknown> | null>;
export function savePlaybackProgress(input: Record<string, unknown>): Promise<Record<string, unknown> | null>;
export function getPlaybackHistory(userId: string, mediaId: string, episodeId?: string): Promise<Record<string, unknown> | null>;
export function getUserPlaybackHistory(userId: string, limit?: number): Promise<Record<string, unknown>[]>;
export function deletePlaybackHistory(userId: string, mediaId: string, episodeId?: string): Promise<boolean>;
export function upsertUser(input: Record<string, unknown>): Promise<Record<string, unknown> | null>;
export function getUserByEmail(email: string): Promise<Record<string, unknown> | null>;
export function getUserById(id: string): Promise<Record<string, unknown> | null>;
export function getAllUsers(limit?: number): Promise<Record<string, unknown>[]>;
export function updateUserRole(id: string, role: "owner" | "user"): Promise<Record<string, unknown> | null>;
export function createAuthSession(input: Record<string, unknown>): Promise<Record<string, unknown> | null>;
export function getAuthSession(tokenHash: string): Promise<Record<string, unknown> | null>;
export function revokeAuthSession(tokenHash: string): Promise<boolean>;
export function revokeUserSessions(userId: string): Promise<number>;
export function createPlaybackSession(input: Record<string, unknown>): Promise<Record<string, unknown> | null>;
export function getPlaybackSession(tokenHash: string): Promise<Record<string, unknown> | null>;
export function revokePlaybackSession(tokenHash: string): Promise<boolean>;
