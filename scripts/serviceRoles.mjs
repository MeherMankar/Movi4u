import { existsSync } from "node:fs";

const roles = ["api", "bot", "indexer"];

function isTrue(value) {
  return typeof value === "string" && value.toLowerCase() === "true";
}

function isSet(value) {
  return value !== undefined && value !== "";
}

export function resolveServiceRole(env = process.env) {
  const canonical = env.MOVI4U_SERVICE_ROLE;
  const legacyRun = {
    api: env.RUN_API,
    bot: env.RUN_BOT,
    indexer: env.RUN_INDEXER,
  };
  const legacyEnable = {
    bot: env.ENABLE_TELEGRAM_BOT,
    indexer: env.ENABLE_TELEGRAM_INDEXER,
  };

  if (canonical !== undefined && canonical !== "") {
    if (!roles.includes(canonical)) throw new Error("MOVI4U_SERVICE_ROLE must be api, bot, or indexer.");
    for (const role of roles) {
      const runName = `RUN_${role === "indexer" ? "INDEXER" : role.toUpperCase()}`;
      if (isSet(env[runName]) && ((isTrue(env[runName]) && role !== canonical) || (!isTrue(env[runName]) && role === canonical))) {
        throw new Error(`Conflicting ${runName} and MOVI4U_SERVICE_ROLE.`);
      }
      if (role === "bot" || role === "indexer") {
        const enableName = `ENABLE_TELEGRAM_${role === "indexer" ? "INDEXER" : "BOT"}`;
        if (isSet(env[enableName]) && ((isTrue(env[enableName]) && role !== canonical) || (!isTrue(env[enableName]) && role === canonical))) {
          throw new Error(`Conflicting ${enableName} and MOVI4U_SERVICE_ROLE.`);
        }
      }
    }
    validateRoleCredentials(canonical, env);
    return canonical;
  }

  const explicitLegacy = ["api", "bot", "indexer"].filter((role) => isSet(legacyRun[role]));
  if (explicitLegacy.length) {
    for (const role of ["api", "bot", "indexer"]) {
      if (isSet(legacyRun[role]) && !["true", "false"].includes(String(legacyRun[role]).toLowerCase())) {
        throw new Error(`RUN_${role === "indexer" ? "INDEXER" : role.toUpperCase()} must be true or false.`);
      }
    }
    if (isSet(legacyEnable.bot) && isTrue(legacyEnable.bot) !== isTrue(legacyRun.bot)) {
      throw new Error("Conflicting RUN_BOT and ENABLE_TELEGRAM_BOT.");
    }
    if (isSet(legacyEnable.indexer) && isTrue(legacyEnable.indexer) !== isTrue(legacyRun.indexer)) {
      throw new Error("Conflicting RUN_INDEXER and ENABLE_TELEGRAM_INDEXER.");
    }
    const enabled = ["api", "bot", "indexer"].filter((role) => isTrue(legacyRun[role]));
    if (enabled.length !== 1) throw new Error("Exactly one legacy RUN_* role must be true.");
    validateRoleCredentials(enabled[0], env);
    return enabled[0];
  }

  if (isSet(legacyEnable.bot) || isSet(legacyEnable.indexer)) {
    if (isSet(legacyEnable.bot) && isSet(legacyEnable.indexer) && (isTrue(legacyEnable.bot) || isTrue(legacyEnable.indexer))) {
      if (isTrue(legacyEnable.bot) && isTrue(legacyEnable.indexer)) throw new Error("Only one Telegram role may be enabled.");
    }
    if (isTrue(legacyEnable.bot)) {
      validateRoleCredentials("bot", env);
      return "bot";
    }
    if (isTrue(legacyEnable.indexer)) {
      validateRoleCredentials("indexer", env);
      return "indexer";
    }
  }
  if (isSet(env.RENDER_EXTERNAL_URL)) {
    validateRoleCredentials("api", env);
    return "api";
  }
  throw new Error("No service role configured. Set MOVI4U_SERVICE_ROLE or explicit legacy RUN_* variables.");
}

export function validateRoleCredentials(role, env = process.env) {
  if (role === "api") {
    if (!env.MONGO_URI) throw new Error("MONGO_URI is required for API role.");
    if (!env.PORT) throw new Error("PORT is required for API role.");
  }
  if (role === "bot") {
    if (!env.MONGO_URI) throw new Error("MONGO_URI is required for bot role.");
    if (!env.TELEGRAM_BOT_TOKEN) throw new Error("TELEGRAM_BOT_TOKEN is required for bot role.");
  }
  if (role === "indexer") {
    if (!env.MONGO_URI) throw new Error("MONGO_URI is required for indexer role.");
    if (!env.TELEGRAM_API_ID || !env.TELEGRAM_API_HASH || !env.TELEGRAM_USERBOT_SESSION) {
      throw new Error("MTProto indexer credentials are required.");
    }
  }
  return true;
}

if (process.argv[1] && existsSync(process.argv[1]) && process.argv[1].replace(/\\/g, "/").endsWith("/scripts/serviceRoles.mjs")) {
  try {
    const role = resolveServiceRole();
    if (process.argv.includes("--shell")) process.stdout.write(`MOVI4U_SERVICE_ROLE=${role}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
