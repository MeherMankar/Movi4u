import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions/index.js";
import { writeFile } from "node:fs/promises";
import path from "node:path";

const apiId = Number(process.env.TELEGRAM_API_ID);
const apiHash = process.env.TELEGRAM_API_HASH;
if (!Number.isSafeInteger(apiId) || apiId <= 0 || !apiHash) {
  throw new Error("Set TELEGRAM_API_ID and TELEGRAM_API_HASH before generating a userbot session.");
}

const terminal = createInterface({ input: stdin, output: stdout });
const client = new TelegramClient(new StringSession(""), apiId, apiHash, {
  connectionRetries: 5,
});

try {
  await client.start({
    phoneNumber: () => terminal.question("Telegram phone number (with country code): "),
    password: () => terminal.question("Telegram two-step verification password: "),
    phoneCode: () => terminal.question("Login code from Telegram: "),
    onError: (error) => console.error("Telegram login failed:", error.message),
  });

  const exportPath = path.resolve("telegram-userbot-session.txt");
  await writeFile(exportPath, `${client.session.save()}\n`, { encoding: "utf8", mode: 0o600 });
  console.log(`\nLogin succeeded. A protected local session export was written to:\n${exportPath}`);
  console.log("Store it as TELEGRAM_USERBOT_SESSION, remove the file after use, and never share or commit it.");
} finally {
  terminal.close();
  await client.disconnect();
}
