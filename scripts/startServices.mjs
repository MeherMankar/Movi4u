import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const services = [
  { name: "api", args: ["--enable-source-maps", "artifacts/api-server/dist/index.mjs"] },
  { name: "bot", args: ["artifacts/tg-bot/src/bot.mjs"] },
  { name: "indexer", args: ["artifacts/tg-bot/src/indexer.mjs"] },
];

export function superviseServices({
  spawnProcess = spawn,
  runtime = process,
  logger = console,
  timeoutMs = 15_000,
  serviceList = services,
} = {}) {
  const configuredServices = String(runtime.env.MOVI4U_SERVICES || "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  const enabledServiceList = configuredServices.length
    ? serviceList.filter(({ name }) => configuredServices.includes(name))
    : serviceList;
  const apiId = Number(runtime.env.TELEGRAM_API_ID);
  const hasUserbotCredentials = Number.isSafeInteger(apiId) && apiId > 0 &&
    Boolean(runtime.env.TELEGRAM_API_HASH);
  const indexerEnabled = runtime.env.ENABLE_TELEGRAM_INDEXER === "true" && hasUserbotCredentials;
  if (runtime.env.ENABLE_TELEGRAM_INDEXER === "true" && !hasUserbotCredentials) {
    logger.error("[supervisor] optional indexer disabled: ENABLE_TELEGRAM_INDEXER=true requires TELEGRAM_API_ID and TELEGRAM_API_HASH");
  }
  const servicesToStart = enabledServiceList.filter(({ name }) =>
    name !== "indexer" ||
    indexerEnabled,
  );

  const children = [];
  let stopping = false;
  let resolveCompletion;
  const completion = new Promise((resolvePromise) => {
    resolveCompletion = resolvePromise;
  });

  const isActive = (child) => child.exitCode === null && child.signalCode === null;
  const waitForClose = (child) => isActive(child)
    ? new Promise((resolvePromise) => child.once("close", resolvePromise))
    : Promise.resolve();

  function stopAll(exitCode, reason) {
    if (stopping) return;
    stopping = true;
    logger[exitCode === 0 ? "log" : "error"](`[supervisor] ${reason}; stopping all services`);

    const activeChildren = children.filter(({ child }) => isActive(child));
    const closed = Promise.all(activeChildren.map(({ child }) => waitForClose(child)));
    for (const { child } of activeChildren) child.kill("SIGTERM");

    const forceKillTimer = setTimeout(() => {
      for (const { child } of activeChildren) {
        if (isActive(child)) child.kill("SIGKILL");
      }
    }, timeoutMs);

    void closed.then(() => {
      clearTimeout(forceKillTimer);
      runtime.exitCode = exitCode;
      resolveCompletion(exitCode);
    });
  }

  runtime.once("SIGTERM", () => stopAll(0, "SIGTERM received"));
  runtime.once("SIGINT", () => stopAll(0, "SIGINT received"));

  if (!servicesToStart.length) {
    logger.error(`[supervisor] MOVI4U_SERVICES selected no known services: ${configuredServices.join(", ")}`);
    runtime.exitCode = 1;
    resolveCompletion(1);
    return completion;
  }

  if (enabledServiceList.some(({ name }) => name === "indexer") &&
      !servicesToStart.some(({ name }) => name === "indexer")) {
    logger.log("[supervisor] optional userbot indexer disabled; the bot will index new channel posts");
  }

  for (const service of servicesToStart) {
    let failureHandled = false;
    const handleFailure = (reason) => {
      if (failureHandled) return;
      failureHandled = true;
      if (service.name === "indexer") {
        logger.error(`[supervisor] optional indexer ${reason}; API and bot will continue running`);
        return;
      }
      stopAll(1, `${service.name} ${reason}`);
    };

    let child;
    try {
      child = spawnProcess(process.execPath, service.args, {
        env: runtime.env,
        stdio: "inherit",
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      handleFailure(`could not start: ${message}`);
      if (service.name !== "indexer") break;
      continue;
    }

    children.push({ name: service.name, child });
    child.once("error", (error) => {
      handleFailure(`failed to start: ${error.message}`);
    });
    child.once("exit", (code, signal) => {
      if (stopping) return;
      const status = signal ? `signal ${signal}` : `exit code ${code}`;
      handleFailure(`exited unexpectedly (${status})`);
    });
  }

  if (!stopping) {
    logger.log(`[supervisor] started ${children.map(({ name }) => name).join(", ")}`);
  }

  return completion;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await superviseServices();
}
