import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { Bot } from "grammy";
import { describe, expect, it, vi } from "vitest";
import { TelegramService } from "../src/modules/telegram/telegram.service.js";

describe("TelegramService", () => {
  it("上传文档时关闭 Telegram 的内容类型检测", async () => {
    const sendDocument = vi.fn().mockResolvedValue({
      chat: { id: -100123 },
      message_id: 456,
      document: {
        file_id: "telegram-file",
        file_unique_id: "unique-file",
        file_size: 6,
      },
    });
    const bot = {
      api: { sendDocument },
    } as unknown as Bot;
    const service = new TelegramService(bot, "-100123");

    await service.uploadFile(
      Readable.from([Buffer.from("GIF89a")]),
      "animation.gif",
      "image/gif",
    );

    expect(sendDocument).toHaveBeenCalledOnce();
    expect(sendDocument.mock.calls[0]?.[2]).toMatchObject({
      caption: "animation.gif",
      disable_content_type_detection: true,
    });
  });

  it("从配置的 Telegram Bot API 地址下载相对路径文件", async () => {
    const getFile = vi.fn().mockResolvedValue({
      file_path: "documents/file_1.bin",
    });
    const bot = {
      token: "test-token",
      api: { getFile },
    } as unknown as Bot;
    const fetchMock = vi.fn().mockResolvedValue(
      new Response("telegram-data", { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    try {
      const service = new TelegramService(
        bot,
        "-100123",
        "http://telegram-bot-api:8081",
      );
      const stream = await service.downloadFile("telegram-file");

      expect(await readStream(stream)).toBe("telegram-data");
      expect(fetchMock).toHaveBeenCalledWith(
        "http://telegram-bot-api:8081/file/bottest-token/documents/file_1.bin",
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("本地模式直接读取 Telegram Bot API 共享目录中的文件", async () => {
    const root = await mkdtemp(join(tmpdir(), "mifun-telegram-"));
    const documents = join(root, "bot", "documents");
    const filePath = join(documents, "file_2.bin");
    await mkdir(documents, { recursive: true });
    await writeFile(filePath, "local-data");

    try {
      const bot = {
        token: "test-token",
        api: {
          getFile: vi.fn().mockResolvedValue({ file_path: filePath }),
        },
      } as unknown as Bot;
      const service = new TelegramService(
        bot,
        "-100123",
        "http://telegram-bot-api:8081",
        root,
      );

      expect(await readStream(await service.downloadFile("telegram-file")))
        .toBe("local-data");
      expect(await readStream(
        await service.downloadFile("telegram-file", { start: 2, end: 5 }),
      )).toBe("cal-");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("向 Telegram 文件接口转发 Range 并兼容忽略 Range 的服务", async () => {
    const getFile = vi.fn().mockResolvedValue({
      file_path: "documents/file_3.bin",
    });
    const bot = {
      token: "test-token",
      api: { getFile },
    } as unknown as Bot;
    const fetchMock = vi.fn().mockResolvedValue(
      new Response("0123456789", { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    try {
      const service = new TelegramService(
        bot,
        "-100123",
        "http://telegram-bot-api:8081",
      );
      const stream = await service.downloadFile(
        "telegram-file",
        { start: 3, end: 6 },
      );

      expect(await readStream(stream)).toBe("3456");
      expect(fetchMock).toHaveBeenCalledWith(
        "http://telegram-bot-api:8081/file/bottest-token/documents/file_3.bin",
        { headers: { range: "bytes=3-6" } },
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("拒绝读取 Telegram 本地共享目录之外的文件", async () => {
    const root = await mkdtemp(join(tmpdir(), "mifun-telegram-root-"));
    const outside = await mkdtemp(join(tmpdir(), "mifun-telegram-outside-"));
    const filePath = join(outside, "file.bin");
    await writeFile(filePath, "outside-data");

    try {
      const bot = {
        token: "test-token",
        api: {
          getFile: vi.fn().mockResolvedValue({ file_path: filePath }),
        },
      } as unknown as Bot;
      const service = new TelegramService(
        bot,
        "-100123",
        "http://telegram-bot-api:8081",
        root,
      );

      await expect(service.downloadFile("telegram-file")).rejects.toThrow(
        "超出允许目录",
      );
    } finally {
      await Promise.all([
        rm(root, { recursive: true, force: true }),
        rm(outside, { recursive: true, force: true }),
      ]);
    }
  });
});

async function readStream(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString();
}
