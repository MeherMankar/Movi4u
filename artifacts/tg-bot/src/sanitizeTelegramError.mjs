export function sanitizeTelegramErrorMessage(error, token) {
  let message = String(error?.message ?? error);
  if (token) message = message.split(token).join('[REDACTED]');
  return message.replace(/(https?:\/\/[^/\s]+\/bot)[^/\s]+/gi, '$1[REDACTED]');
}
