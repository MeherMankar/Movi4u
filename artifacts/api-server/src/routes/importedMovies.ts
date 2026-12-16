import { Router, type IRouter } from "express";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const router: IRouter = Router();
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const storageDir = process.env.MOVIE_STORAGE_DIR
  ? path.resolve(projectRoot, process.env.MOVIE_STORAGE_DIR)
  : path.join(projectRoot, "data", "movies");
const mimeTypes: Record<string, string> = {
  "3g2": "video/3gpp2",
  "3gp": "video/3gpp",
  "asf": "video/x-ms-asf",
  "avi": "video/x-msvideo",
  "f4v": "video/mp4",
  "flv": "video/x-flv",
  "m2ts": "video/mp2t",
  "m4v": "video/x-m4v",
  "mkv": "video/x-matroska",
  "mov": "video/quicktime",
  "mpg": "video/mpeg",
  "mpeg": "video/mpeg",
  "mp4": "video/mp4",
  "mts": "video/mp2t",
  "ogv": "video/ogg",
  "ts": "video/mp2t",
  "vob": "video/mpeg",
  "webm": "video/webm",
  "wmv": "video/x-ms-wmv",
};

router.get("/imported-movies", (req, res, next) => {
  const source = req.query.source;
  const match = typeof source === "string" ? source.match(
    /^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.(3g2|3gp|asf|avi|f4v|flv|m2ts|m4v|mkv|mov|mpg|mpeg|mp4|mts|ogv|ts|vob|webm|wmv)$/i,
  ) : null;
  if (!match) {
    res.status(404).json({ error: "Imported video not found." });
    return;
  }

  const filename = `${match[1]}.${match[2].toLowerCase()}`;
  const filePath = path.join(storageDir, filename);
  if (!existsSync(filePath)) {
    res.status(404).json({ error: "Imported video not found." });
    return;
  }

  res.sendFile(filePath, {
    headers: {
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, max-age=3600",
      "Content-Type": mimeTypes[match[2].toLowerCase()],
    },
  }, (error) => {
    if (error && !res.headersSent) next(error);
  });
});

export default router;
