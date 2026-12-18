import { readFile } from "node:fs/promises";

export async function loadUserbotSession(configuredSession, sessionFile) {
  if (configuredSession) return configuredSession;
  try {
    return (await readFile(sessionFile, "utf8")).trim();
  } catch (error) {
    if (error?.code === "ENOENT") return "";
    throw error;
  }
}
