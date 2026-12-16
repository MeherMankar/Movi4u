import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions/index.js";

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

  console.log("\nUserbot session (store as TELEGRAM_USERBOT_SESSION; never share it):\n");
  console.log(client.session.save());
} finally {
  terminal.close();
  await client.disconnect();
}
