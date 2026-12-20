import { cp } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "artifacts", "movi4u-app", "dist", "public");
const destination = path.join(root, "artifacts", "api-server", "dist", "public");

await cp(source, destination, { recursive: true });
