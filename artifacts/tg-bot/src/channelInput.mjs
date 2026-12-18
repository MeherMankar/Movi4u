const CHAT_ID_PATTERN = /^-?\d{5,30}$/;
const USERNAME_PATTERN = /^@?[A-Za-z][A-Za-z0-9_]{4,31}$/;

export function parseChannelInput(message) {
  const forwardOrigin = message?.forward_origin;
  if (
    (forwardOrigin?.type === "channel" || forwardOrigin?.type === "chat") &&
    forwardOrigin.chat?.id != null
  ) {
    return String(forwardOrigin.chat.id);
  }

  if (message?.forward_from_chat?.id != null) {
    return String(message.forward_from_chat.id);
  }

  const input = String(message?.text ?? "").trim();
  if (CHAT_ID_PATTERN.test(input)) return input;

  if (/^https?:\/\//i.test(input)) {
    try {
      const url = new URL(input);
      const hostname = url.hostname.toLowerCase().replace(/^www\./, "");
      if (hostname !== "t.me" && hostname !== "telegram.me") return null;

      const segments = url.pathname.split("/").filter(Boolean);
      if (segments[0] === "c" && /^\d+$/.test(segments[1] || "")) {
        return `-100${segments[1]}`;
      }

      const username = segments[0] === "s" ? segments[1] : segments[0];
      if (username && USERNAME_PATTERN.test(username)) {
        return username.startsWith("@") ? username : `@${username}`;
      }
    } catch {
      return null;
    }
    return null;
  }

  if (USERNAME_PATTERN.test(input)) return input.startsWith("@") ? input : `@${input}`;
  return null;
}

export function getTelegramChatId(entity) {
  const id = String(entity?.id ?? "");
  if (!/^\d+$/.test(id)) {
    throw new Error("Telegram did not return a valid channel or group ID.");
  }

  if (entity.className === "Channel" || entity.className === "ChannelForbidden") {
    return `-100${id}`;
  }
  if (entity.className === "Chat") return `-${id}`;
  throw new Error("That Telegram account is not a channel or group.");
}
