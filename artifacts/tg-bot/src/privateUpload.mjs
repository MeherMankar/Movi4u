import { getAllChannels } from "@workspace/db/mongo";
import { indexBotApiChannelPost } from "./botApiChannelIndexer.mjs";
import { videoExtensionFor } from "./importSupport.mjs";

function getVideoFile(message) {
  const file = message?.video || message?.document;
  if (!file) return null;
  const document = {
    mimeType: String(file.mime_type || "").toLowerCase(),
    attributes: [
      ...(file.file_name
        ? [{ className: "DocumentAttributeFilename", fileName: file.file_name }]
        : []),
      ...(message.video ? [{ className: "DocumentAttributeVideo" }] : []),
    ],
  };
  const extension = videoExtensionFor(document);
  return extension ? { file, extension } : null;
}

export async function copyPrivateTelegramUpload({
  message,
  userId,
  ownerId,
  chatType,
  storageChatId,
  api,
  getChannels = getAllChannels,
  indexPost = indexBotApiChannelPost,
  tmdbApiKey = process.env.TMDB_API_KEY || "",
}) {
  if (chatType !== "private") return { status: "private_chat_required" };
  if (!ownerId || String(userId) !== String(ownerId)) return { status: "owner_only" };
  if (!storageChatId) return { status: "storage_not_configured" };

  const video = getVideoFile(message);
  if (!video) return { status: message?.video || message?.document ? "unsupported" : "no_video" };

  const channelId = String(storageChatId);
  const channel = (await getChannels()).find((item) =>
    String(item.telegramChannelId || item.telegramChatId) === channelId &&
    item.enabled === true &&
    item.indexingEnabled !== false,
  );
  if (!channel) return { status: "storage_channel_not_approved" };

  const destination = await api.getChat(channelId);
  if (destination.type !== "channel" || destination.username) {
    return { status: "storage_channel_must_be_private" };
  }

  const sourceChatId = message?.chat?.id;
  const sourceMessageId = Number(message?.message_id);
  if (!sourceChatId || !Number.isSafeInteger(sourceMessageId) || sourceMessageId <= 0) {
    return { status: "invalid_message" };
  }

  const copied = await api.copyMessage(channelId, sourceChatId, sourceMessageId);
  if (!Number.isSafeInteger(copied?.message_id) || copied.message_id <= 0) {
    throw new Error("Telegram did not return the copied message ID.");
  }

  const copiedMessage = {
    ...message,
    message_id: copied.message_id,
    chat: destination,
  };
  const result = await indexPost(copiedMessage, channel, { tmdbApiKey });
  return {
    ...result,
    storageChatId: channelId,
    copiedMessageId: copied.message_id,
  };
}
