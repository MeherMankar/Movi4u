export function getTelegramSessionStartupDelayMs(env?: NodeJS.ProcessEnv): number;
export function waitForTelegramSessionStartup(
  env?: NodeJS.ProcessEnv,
  startedAt?: number,
): Promise<void>;
