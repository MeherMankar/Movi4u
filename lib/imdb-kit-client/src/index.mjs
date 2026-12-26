import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 128;
const MAX_OUTPUT_BYTES = 256 * 1024;
const cache = new Map();

function findSearchScript() {
  const paths = [
    resolve(process.cwd(), "scripts", "imdbkit_search.py"),
    resolve(process.cwd(), "..", "..", "scripts", "imdbkit_search.py"),
  ];
  const scriptPath = paths.find((path) => existsSync(path));
  if (!scriptPath) throw new Error("Could not locate scripts/imdbkit_search.py.");
  return scriptPath;
}

function normalizeQuery(value) {
  return String(value || "").trim().replace(/\s+/g, " ").toLowerCase();
}

export function getPythonCommands(env = process.env, platform = process.platform) {
  return [
    env.IMDBKIT_PYTHON_COMMAND,
    env.PYTHON,
    platform === "win32" ? "python" : "python3",
    "python",
  ].filter((command, index, commands) =>
    command && commands.indexOf(command) === index,
  );
}

export function isImdbKitEnabled(value = process.env.IMDBKIT_ENABLED) {
  return value !== "false";
}

function validateCandidates(data) {
  if (!data || !Array.isArray(data.candidates)) {
    throw new Error("IMDbKit returned an invalid response.");
  }
  return data.candidates.filter((candidate) =>
    candidate &&
    typeof candidate.title === "string" &&
    candidate.title.trim() &&
    Number.isFinite(candidate.score) &&
    candidate.score > 80 &&
    (candidate.type === null || candidate.type === "movie" || candidate.type === "tv") &&
    (candidate.year === null || Number.isSafeInteger(candidate.year)),
  );
}

export async function searchImdbKitCandidates(
  query,
  { isSeries = false, enabled = isImdbKitEnabled() } = {},
) {
  const normalizedQuery = normalizeQuery(query);
  if (!enabled || normalizedQuery.length < 2 || normalizedQuery.length > 120) return [];

  const cacheKey = `${isSeries ? "tv" : "movie"}:${normalizedQuery}`;
  const cached = cache.get(cacheKey);
  if (cached && Date.now() - cached.createdAt < CACHE_TTL_MS) return cached.candidates;
  cache.delete(cacheKey);

  const scriptPath = findSearchScript();
  const payload = JSON.stringify({ query: normalizedQuery, isSeries });
  async function runSearch(python) {
    return new Promise((resolvePromise, rejectPromise) => {
      let child;
      try {
        child = spawn(python, [scriptPath], { stdio: ["pipe", "pipe", "pipe"] });
      } catch (error) {
        rejectPromise(error);
        return;
      }

      let stdout = "";
      let stderr = "";
      let settled = false;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (error) rejectPromise(error);
        else resolvePromise(value);
      };
      const timeout = setTimeout(() => {
        child.kill();
        finish(new Error("IMDbKit search timed out."));
      }, 15_000);

      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdin.once("error", (error) =>
        finish(new Error(`Could not send query to IMDbKit: ${error.message}`)),
      );
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
        if (Buffer.byteLength(stdout) > MAX_OUTPUT_BYTES) {
          child.kill();
          finish(new Error("IMDbKit response exceeded the size limit."));
        }
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
        if (Buffer.byteLength(stderr) > MAX_OUTPUT_BYTES) stderr = stderr.slice(-MAX_OUTPUT_BYTES);
      });
      child.once("error", (error) => {
        const startupError = new Error(`Could not start IMDbKit with "${python}": ${error.message}`);
        startupError.code = error.code;
        finish(startupError);
      });
      child.once("close", (code) => {
        if (code !== 0) {
          finish(new Error(`IMDbKit exited with code ${code}: ${stderr.trim() || "no details"}`));
          return;
        }
        try {
          finish(null, validateCandidates(JSON.parse(stdout)));
        } catch (error) {
          finish(error);
        }
      });
      child.stdin.end(payload);
    });
  }

  let candidates;
  let startupError;
  for (const python of getPythonCommands()) {
    try {
      candidates = await runSearch(python);
      startupError = null;
      break;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      startupError = error;
    }
  }
  if (startupError) {
    throw new Error(
      `Could not find a Python interpreter for IMDbKit. Configure IMDBKIT_PYTHON_COMMAND ` +
      `or add the Heroku Python buildpack: ${startupError.message}`,
    );
  }

  if (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value);
  cache.set(cacheKey, { candidates, createdAt: Date.now() });
  return candidates;
}
