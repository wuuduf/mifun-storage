import { createReadStream } from "node:fs";
import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import type { Bot } from "grammy";
import type {
  TelegramDownloadRange,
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

  async downloadFile(
    fileId: string,
    range?: TelegramDownloadRange,
  ): Promise<Readable> {
    const file = await this.bot.api.getFile(fileId);

    if (!file.file_path) {
      throw new Error("Telegram 未返回文件下载路径");
    }

    if (isAbsolute(file.file_path)) {
      return this.openLocalFile(file.file_path, range);
    }

    const url = `${this.apiRoot}/file/bot${this.bot.token}/${file.file_path}`;
    const response = range
      ? await fetch(url, {
          headers: { range: `bytes=${range.start}-${range.end}` },
        })
      : await fetch(url);

    if (!response.ok || !response.body) {
      throw new Error(`Telegram 文件下载失败（HTTP ${response.status}）`);
    }

    const stream = Readable.fromWeb(
      response.body as import("node:stream/web").ReadableStream,
    );
    if (!range || response.status === 206) return stream;

    // 部分 Telegram 兼容服务会忽略 Range 并返回 200。仍然裁剪为客户端
    // 请求的区间，保证 Content-Range 与响应体一致；本地 Bot API 模式不会
    // 走到这个较慢的回退路径。
    return sliceReadable(stream, range.start, range.end);
  }

  private async openLocalFile(
    filePath: string,
    range?: TelegramDownloadRange,
  ): Promise<Readable> {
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

    return createReadStream(
      resolvedFilePath,
      range ? { start: range.start, end: range.end } : undefined,
    );
  }
}

function sliceReadable(
  source: Readable,
  start: number,
  end: number,
): Readable {
  return Readable.from((async function* () {
    let skipped = 0;
    let remaining = end - start + 1;
    try {
      for await (const value of source) {
        let chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
        if (skipped < start) {
          const skip = Math.min(start - skipped, chunk.length);
          skipped += skip;
          chunk = chunk.subarray(skip);
        }
        if (!chunk.length) continue;

        const length = Math.min(remaining, chunk.length);
        yield chunk.subarray(0, length);
        remaining -= length;
        if (remaining === 0) return;
      }
      if (remaining > 0) {
        throw new Error("Telegram 返回的文件长度小于请求区间");
      }
    } finally {
      source.destroy();
    }
  })());
}
