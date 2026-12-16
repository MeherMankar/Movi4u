import { Router } from "express";
import { assertPublicDestination } from "../lib/sourceAdapters";

const router = Router();

router.get("/video-proxy", async (req, res) => {
  const raw = req.query.url;
  if (!raw || typeof raw !== "string") {
    res.status(400).json({ error: "Missing ?url= parameter" });
    return;
  }

  let targetUrl: URL;
  try {
    targetUrl = await assertPublicDestination(raw);
  } catch {
    res.status(422).json({ error: "The URL is invalid or not a permitted public media destination." });
    return;
  }

  res.setHeader("Cache-Control", "private, no-store");
  res.redirect(302, targetUrl.toString());
});

export default router;
