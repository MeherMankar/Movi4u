import { getAllChannels, getMediaSourceById } from "@workspace/db/mongo";

export function parseTelegramFileReference(reference) {
  const match = /^telegram:channel:(-100\d+):(\d+)$/.exec(String(reference || ""));
  if (!match) return null;
  const messageId = Number(match[2]);
  if (!Number.isSafeInteger(messageId) || messageId <= 0) return null;
  return { chatId: match[1], messageId };
}

export async function forwardIndexedTelegramFile({
  sourceId,
  chatId,
  chatType,
  api,
  getMediaSource = getMediaSourceById,
  getChannels = getAllChannels,
}) {
  if (chatType !== "private") return { status: "private_chat_required" };

  const source = await getMediaSource(String(sourceId));
  if (!source || source.provider !== "telegram") return { status: "source_not_found" };
  if (
    source.isActive === false ||
    source.isAvailable === false ||
    (source.expiresAt && new Date(String(source.expiresAt)).getTime() <= Date.now())
  ) {
    return { status: "source_unavailable" };
  }

  const reference = parseTelegramFileReference(source.sourceReference);
  if (!reference) return { status: "invalid_reference" };

  const channels = await getChannels();
  const channel = channels.find((item) =>
    String(item.telegramChannelId || item.telegramChatId) === reference.chatId &&
    item.enabled === true &&
    item.indexingEnabled !== false,
  );
  if (!channel) return { status: "channel_not_approved" };

  await api.forwardMessage(chatId, reference.chatId, reference.messageId);
  return { status: "sent" };
}
