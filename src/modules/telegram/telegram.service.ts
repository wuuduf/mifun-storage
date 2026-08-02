import { createReadStream } from "node:fs";
import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import type { Bot } from "grammy";
import type {
  TelegramStorage,
  TelegramUploadResult,
} from "../file/file.types.js";
import { InputFile } from "./telegram.client.js";

export class TelegramService implements TelegramStorage {
  constructor(
    private readonly bot: Bot,
    private readonly storageChatId: string,
    private readonly apiRoot = "https://api.telegram.org",
    private readonly localFilesRoot = "",
  ) {}

  async uploadFile(
    stream: Readable,
    filename: string,
    _mimeType?: string,
    thumbnail?: Buffer,
  ): Promise<TelegramUploadResult> {
    const message = await this.bot.api.sendDocument(
      this.storageChatId,
      new InputFile(stream, filename),
      {
        caption: filename,
        disable_content_type_detection: true,
        thumbnail: thumbnail
          ? new InputFile(thumbnail, "thumbnail.jpg")
          : undefined,
      },
    );
    return this.toUploadResult(message);
  }

  private toUploadResult(
    message: Awaited<ReturnType<Bot["api"]["sendDocument"]>>,
  ): TelegramUploadResult {
    const document = message.document;

    if (!document) {
      throw new Error("Telegram 未返回 document 信息");
    }

    return {
      chatId: BigInt(message.chat.id),
      messageId: BigInt(message.message_id),
      fileId: document.file_id,
      fileUniqueId: document.file_unique_id ?? null,
      fileSize: BigInt(document.file_size ?? 0),
      thumbnail: document.thumbnail
        ? {
            fileId: document.thumbnail.file_id,
            fileUniqueId:
              document.thumbnail.file_unique_id ?? null,
            width: document.thumbnail.width,
            height: document.thumbnail.height,
            fileSize: document.thumbnail.file_size === undefined
              ? null
              : BigInt(document.thumbnail.file_size),
          }
        : null,
    };
  }

  async downloadFile(fileId: string): Promise<Readable> {
    const file = await this.bot.api.getFile(fileId);

    if (!file.file_path) {
      throw new Error("Telegram 未返回文件下载路径");
    }

    if (isAbsolute(file.file_path)) {
      return this.openLocalFile(file.file_path);
    }

    const url = `${this.apiRoot}/file/bot${this.bot.token}/${file.file_path}`;
    const response = await fetch(url);

    if (!response.ok || !response.body) {
      throw new Error(`Telegram 文件下载失败（HTTP ${response.status}）`);
    }

    return Readable.fromWeb(
      response.body as import("node:stream/web").ReadableStream,
    );
  }

  private async openLocalFile(filePath: string): Promise<Readable> {
    if (!this.localFilesRoot) {
      throw new Error(
        "Telegram Bot API 返回了本地文件路径，但未配置 " +
          "TELEGRAM_LOCAL_FILES_ROOT",
      );
    }

    const configuredRoot = resolve(this.localFilesRoot);
    const [rootPath, resolvedFilePath] = await Promise.all([
      realpath(configuredRoot),
      realpath(filePath),
    ]);
    const pathFromRoot = relative(rootPath, resolvedFilePath);

    if (
      pathFromRoot === ".." ||
      pathFromRoot.startsWith(`..${sep}`) ||
      isAbsolute(pathFromRoot)
    ) {
      throw new Error("Telegram 返回的本地文件路径超出允许目录");
    }

    return createReadStream(resolvedFilePath);
  }
}
