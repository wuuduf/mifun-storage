import { Bot, InputFile } from "grammy";

export function createTelegramBot(
  token: string,
  apiRoot = "https://api.telegram.org",
): Bot {
  return new Bot(token, {
    client: { apiRoot },
  });
}

export { InputFile };
