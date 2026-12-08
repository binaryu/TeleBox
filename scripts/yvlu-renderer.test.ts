import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { renderQuoteSticker } from "../src/utils/yvlu/quoteRenderer";

test("renders Chinese, rich entities, reply, tag, and emoji into transparent WebP <= 512px", async () => {
  const emojiDir = fs.mkdtempSync(path.join(os.tmpdir(), "yvlu-emoji-"));
  // Seed a tiny 16x16 orange PNG for 🚀 so the test stays deterministic and offline.
  const rocketPng = await sharp({
    create: { width: 16, height: 16, channels: 4, background: { r: 255, g: 120, b: 30, alpha: 1 } },
  }).png().toBuffer();
  fs.writeFileSync(path.join(emojiDir, "1f680.png"), rocketPng);

  try {
    const avatar = await sharp({
      create: { width: 64, height: 64, channels: 4, background: { r: 60, g: 140, b: 240, alpha: 1 } },
    }).png().toBuffer();

    const text = "你好 TeleBox 🚀 加粗 代码 剧透";
    const webp = await renderQuoteSticker(
      [
        {
          sender: { id: 1001, name: "二进制", avatar, senderTag: "群主", senderTagRole: "owner" },
          showAvatar: true,
          text,
          entities: [
            { offset: text.indexOf("加粗"), length: 2, type: "bold" },
            { offset: text.indexOf("代码"), length: 2, type: "code" },
            { offset: text.indexOf("剧透"), length: 2, type: "spoiler" },
          ],
          reply: { name: "路人甲", text: "这是一条被引用的历史消息内容，用来验证单行截断效果" },
        },
      ],
      { theme: "dark", emojiCacheDir: emojiDir }
    );

    assert.equal(webp.subarray(0, 4).toString("ascii"), "RIFF");
    assert.equal(webp.subarray(8, 12).toString("ascii"), "WEBP");

    const meta = await sharp(webp).metadata();
    assert.ok(meta.width && meta.width <= 512);
    assert.ok(meta.height && meta.height <= 512);
    assert.equal(meta.hasAlpha, true);
  } finally {
    fs.rmSync(emojiDir, { recursive: true, force: true });
  }
});

test("renders multi-message light theme quote with merged sender bubbles and media", async () => {
  const photo = await sharp({
    create: { width: 320, height: 180, channels: 3, background: { r: 40, g: 180, b: 120 } },
  }).png().toBuffer();

  const webp = await renderQuoteSticker(
    [
      {
        sender: { id: 42, name: "Alice", firstName: "Alice" },
        showAvatar: true,
        text: "第一条消息",
      },
      {
        sender: { id: 42, name: "Alice", firstName: "Alice" },
        showAvatar: false,
        text: "同一人第二条连发消息带图片",
        media: photo,
      },
      {
        sender: { id: 99, name: "Bob", firstName: "Bob", senderTag: "管理员", senderTagRole: "admin" },
        showAvatar: true,
        text: "Bob 回复",
      },
    ],
    { theme: "light", emojiCacheDir: os.tmpdir() }
  );

  const meta = await sharp(webp).metadata();
  assert.equal(meta.format, "webp");
  assert.ok(meta.width && meta.width <= 512);
});

test("renders standalone sticker with header bubble", async () => {
  const sticker = await sharp({
    create: { width: 256, height: 256, channels: 4, background: { r: 220, g: 50, b: 90, alpha: 1 } },
  }).webp().toBuffer();

  const webp = await renderQuoteSticker(
    [
      {
        sender: { id: 7, name: "贴纸用户", firstName: "贴" },
        showAvatar: true,
        text: "",
        media: sticker,
        isStandaloneSticker: true,
      },
    ],
    { emojiCacheDir: os.tmpdir() }
  );

  const meta = await sharp(webp).metadata();
  assert.equal(meta.format, "webp");
  assert.ok(meta.width && meta.width <= 512);
  assert.ok(meta.height && meta.height <= 512);
});

test("renders Unicode fancy script/fraktur/double-struck text and symbols", async () => {
  const webp = await renderQuoteSticker(
    [
      {
        sender: { id: 123, name: "𝓗𝓮𝓵𝓵𝓸 ✦", firstName: "𝓗", senderTag: "𝔙ℑ𝔓", senderTagRole: "admin" },
        showAvatar: true,
        text: "花体测试：𝓗𝓮𝓵𝓵𝓸 𝔗𝔢𝔩𝔢𝔅𝔬𝔵 𝕋𝕖𝕤𝕥 𝒜𝒷𝒸 ♡",
      },
    ],
    { emojiCacheDir: os.tmpdir() }
  );

  const meta = await sharp(webp).metadata();
  assert.equal(meta.format, "webp");
  assert.ok(meta.width && meta.width <= 512);
});

test("aborts immediately when signal is already aborted", async () => {
  const controller = new AbortController();
  controller.abort(new Error("cancelled"));
  await assert.rejects(
    renderQuoteSticker([{ sender: { id: 1, name: "A" }, showAvatar: true, text: "hi" }], {
      signal: controller.signal,
    }),
    /cancelled/
  );
});
