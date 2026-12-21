import {
  createMediaSource,
  findByTelegramMessage,
  findMediaSourceByReference,
  isDuplicateKeyError,
  updateMediaSource,
  upsertMediaItem,
  upsertTelegramMedia,
} from "@workspace/db/mongo";
import { parseFileName, semanticKey } from "./fileParser.mjs";
import { videoExtensionFor } from "./importSupport.mjs";
import { findTmdbApproval } from "./tmdbApproval.mjs";
import { isCamOrTheaterPrint } from "./sourceMetadata.mjs";

export async function indexBotApiChannelPost(message, channel, {
  tmdbApiKey = "",
  findByTelegramMessageFn = findByTelegramMessage,
  findMediaSourceByReferenceFn = findMediaSourceByReference,
  isDuplicateKeyErrorFn = isDuplicateKeyError,
  createMediaSourceFn = createMediaSource,
  updateMediaSourceFn = updateMediaSource,
  upsertMediaItemFn = upsertMediaItem,
  upsertTelegramMediaFn = upsertTelegramMedia,
  findTmdbApprovalFn = findTmdbApproval,
} = {}) {
  const chatId = String(message?.chat?.id || "");
  const messageId = Number(message?.message_id);
  if (!/^-?\d+$/.test(chatId) || !Number.isSafeInteger(messageId) || messageId <= 0) {
    return { status: "invalid" };
  }

  const file = message.video || message.document;
  if (!file) return { status: "no_video" };

  const filename = String(file.file_name || "");
  const document = {
    mimeType: String(file.mime_type || "").toLowerCase(),
    attributes: [
      ...(filename ? [{ className: "DocumentAttributeFilename", fileName: filename }] : []),
      ...(message.video ? [{ className: "DocumentAttributeVideo" }] : []),
    ],
  };
  const extension = videoExtensionFor(document);
  if (!extension) return { status: "unsupported" };

  const blockedRelease = isCamOrTheaterPrint(message.caption, filename);
  if (blockedRelease) return { status: "blocked_release" };
  if (await findByTelegramMessageFn(chatId, messageId)) return { status: "duplicate" };

  const parsed = parseFileName(filename || message.caption || "", {
    channelNames: [channel?.title, channel?.username, message.chat?.title, message.chat?.username],
  });
  const approval = await findTmdbApprovalFn(parsed.title, {
    year: parsed.releaseYear,
    isSeries: parsed.season != null || parsed.episode != null,
    apiKey: tmdbApiKey,
  });
  if (!approval) {
    return {
      status: "unverified",
      parsedTitle: parsed.title,
      releaseYear: parsed.releaseYear,
    };
  }

  const title =
    approval.hit.title ||
    approval.hit.name ||
    approval.hit.original_title ||
    approval.hit.original_name;
  if (!title) {
    return {
      status: "unverified",
      parsedTitle: parsed.title,
      releaseYear: parsed.releaseYear,
    };
  }

  const releaseYear = Number(
    String(approval.hit.release_date || approval.hit.first_air_date || "").slice(0, 4),
  ) || parsed.releaseYear || undefined;
  const tags = [parsed.quality, parsed.language, parsed.codec, parsed.source].filter(Boolean);
  const sourceReference = `telegram:channel:${chatId}:${messageId}`;
  const mimeType = String(file.mime_type || "").toLowerCase() || null;
  const fileSize = Number(file.file_size) || null;
  const mediaItem = await upsertMediaItemFn({
    tmdbId: approval.hit.id,
    mediaType: approval.type,
    title,
    releaseYear,
    posterPath: approval.hit.poster_path
      ? `https://image.tmdb.org/t/p/w500${approval.hit.poster_path}`
      : null,
    metadata: {
      overview: approval.hit.overview || "",
      voteAverage: approval.hit.vote_average ?? null,
      genreIds: approval.hit.genre_ids ?? [],
      telegramChatId: chatId,
      telegramMessageId: messageId,
      sourceType: "telegram_document",
      category: parsed.category,
      tags,
    },
  });
  if (!mediaItem?.id) {
    throw new Error("Could not save the TMDB-approved media item.");
  }

  let mediaSource = await findMediaSourceByReferenceFn("telegram", sourceReference);
  if (!mediaSource && mediaItem?.id) {
    try {
      mediaSource = await createMediaSourceFn({
        mediaId: String(mediaItem.id),
        provider: "telegram",
        sourceType: "telegram",
        sourceReference,
        telegramFileId: file.file_id ? String(file.file_id) : null,
        label: title,
        resolution: null,
        tags,
        releaseType: parsed.releaseType,
        container: extension,
        quality: parsed.quality,
        language: parsed.language,
        mimeType,
        fileSize,
        isActive: true,
        isAvailable: true,
        status: "available",
        supportsRange: true,
        expiresAt: null,
      });
    } catch (error) {
      if (!isDuplicateKeyErrorFn(error)) throw error;
      mediaSource = await findMediaSourceByReferenceFn("telegram", sourceReference);
    }
  } else if (mediaSource?.id && mediaItem?.id) {
    mediaSource = await updateMediaSourceFn(String(mediaSource.id), {
      mediaId: String(mediaItem.id),
      telegramFileId: file.file_id ? String(file.file_id) : null,
      label: title,
      quality: parsed.quality,
      language: parsed.language,
      tags,
      releaseType: parsed.releaseType,
      container: extension,
    });
  }
  if (!mediaSource?.id) {
    throw new Error("Could not save the Telegram media source.");
  }

  await upsertTelegramMediaFn({
    sourceId: mediaSource?.id ? String(mediaSource.id) : null,
    telegramChatId: chatId,
    telegramMessageId: messageId,
    fileReference: sourceReference,
    fileUniqueId: file.file_unique_id ? String(file.file_unique_id) : null,
    fileSize,
    mimeType,
    originalFilename: filename || null,
    cleanTitle: parsed.title,
    quality: parsed.quality,
    language: parsed.language,
    season: parsed.season,
    episode: parsed.episode,
    part: parsed.part,
    semanticKey: semanticKey(parsed),
    duration: Number(file.duration) || null,
    width: Number(file.width) || null,
    height: Number(file.height) || null,
    caption: typeof message.caption === "string" ? message.caption.slice(0, 5000) : null,
    messageDate: message.date ? new Date(message.date * 1000) : null,
    sourceType: "telegram_document",
    container: extension,
  });

  return { status: "indexed", title, sourceReference };
}
