const processStartedAt = Date.now();
let startupWait;

export function getTelegramSessionStartupDelayMs(env = process.env) {
  const configuredDelay = env.TELEGRAM_SESSION_STARTUP_DELAY_MS;
  if (configuredDelay === undefined) return env.DYNO ? 60_000 : 0;

  const delayMs = Number(configuredDelay);
  if (!Number.isSafeInteger(delayMs) || delayMs < 0 || delayMs > 120_000) {
    throw new Error("TELEGRAM_SESSION_STARTUP_DELAY_MS must be an integer from 0 to 120000.");
  }
  return delayMs;
}

export async function waitForTelegramSessionStartup(env = process.env, startedAt = processStartedAt) {
  const remainingMs = getTelegramSessionStartupDelayMs(env) - (Date.now() - startedAt);
  if (remainingMs <= 0) return;

  if (!startupWait) {
    startupWait = new Promise((resolve) => setTimeout(resolve, remainingMs));
  }
  await startupWait;
}
