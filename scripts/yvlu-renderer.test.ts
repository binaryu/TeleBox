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

test("renders owner purple pill, admin green pill, premium star, verified and gift status", async () => {
  const giftPng = await sharp({
    create: { width: 32, height: 32, channels: 4, background: { r: 255, g: 190, b: 40, alpha: 1 } },
  }).png().toBuffer();

  const webp = await renderQuoteSticker(
    [
      {
        sender: {
          id: 1,
          name: "群主大大",
          senderTag: "群主",
          senderTagRole: "owner",
          isPremium: true,
          statusEmojiId: "999001",
        },
        showAvatar: true,
        text: "佩戴礼物状态 + 紫色群主胶囊",
      },
      {
        sender: {
          id: 2,
          name: "管理同学",
          senderTag: "管理员",
          senderTagRole: "admin",
          isPremium: true,
          isVerified: true,
        },
        showAvatar: true,
        text: "会员星星 + 认证 + 绿色管理胶囊",
      },
    ],
    { emojiCacheDir: os.tmpdir(), customEmojis: new Map([["999001", giftPng]]) }
  );

  const meta = await sharp(webp).metadata();
  assert.equal(meta.format, "webp");
  assert.ok(meta.width && meta.width <= 512);

  // Verify purple (B > R > G), green (G > R, G > B), and gold gift icon pixels appear.
  const raw = await sharp(webp).raw().toBuffer();
  let hasPurple = false;
  let hasGreen = false;
  let hasGold = false;
  for (let i = 0; i < raw.length; i += 4) {
    const [r, g, b, a] = [raw[i], raw[i + 1], raw[i + 2], raw[i + 3]];
    if (a < 100) continue;
    if (b > 165 && r > 120 && g < 140 && b - g > 40) hasPurple = true;
    if (g > 150 && r < 110 && g - r > 50) hasGreen = true;
    if (r > 220 && g > 160 && b < 80) hasGold = true;
  }
  assert.ok(hasPurple, "expected purple owner tag pill pixels");
  assert.ok(hasGreen, "expected green admin tag pill pixels");
  assert.ok(hasGold, "expected gold gift status icon pixels");
});

test("wraps long CJK, URLs, and blank paragraphs cleanly across full 512px sticker width", async () => {
  const webp = await renderQuoteSticker(
    [
      {
        sender: { id: 88, name: "长文测试" },
        showAvatar: true,
        text: "这一段中文需要按贴纸的最大可用宽度来尽量铺满再换行，而且标点符号不能孤立掉到行首。\n\n参考链接 https://github.com/binaryu/TeleBox/blob/main/src/plugin/yvlu.ts",
      },
    ],
    { emojiCacheDir: os.tmpdir() }
  );

  const meta = await sharp(webp).metadata();
  assert.equal(meta.format, "webp");
  assert.ok(meta.width && meta.width >= 480 && meta.width <= 512);
  assert.ok(meta.height && meta.height <= 512);

  // Verify the rightmost text pixels sit neatly near the bubble's right padding (no large empty gap, no clipping).
  const { data, info } = await sharp(webp).raw().toBuffer({ resolveWithObject: true });
  let bubbleMaxX = 0;
  let textMaxX = 0;
  for (let y = 45; y < info.height; y++) {
    for (let x = 64; x < info.width; x++) {
      const i = (y * info.width + x) * 4;
      if (data[i + 3] > 20 && x > bubbleMaxX) bubbleMaxX = x;
      if (data[i] > 120 || data[i + 1] > 120 || data[i + 2] > 140) {
        if (x > textMaxX) textMaxX = x;
      }
    }
  }
  const rightGap = bubbleMaxX - textMaxX;
  assert.ok(rightGap >= 10 && rightGap <= 32, `expected balanced rightGap (${rightGap}), bubbleMaxX=${bubbleMaxX}, textMaxX=${textMaxX}`);
});

test("renders grouped bubbles with tail, PeerColor, forwarded/viaBot, truncation, pre/blockquote, reactions, timestamp, and video badge", async () => {
  const emojiDir = fs.mkdtempSync(path.join(os.tmpdir(), "yvlu-emoji-full-"));
  const firePng = await sharp({
    create: { width: 16, height: 16, channels: 4, background: { r: 255, g: 100, b: 30, alpha: 1 } },
  }).png().toBuffer();
  fs.writeFileSync(path.join(emojiDir, "1f525.png"), firePng);

  try {
    const videoThumb = await sharp({
      create: { width: 240, height: 140, channels: 3, background: { r: 30, g: 90, b: 140 } },
    }).png().toBuffer();

    const text1 = "这是一段引用内容\nconst ok = true;";
    const webp = await renderQuoteSticker(
      [
        {
          sender: {
            id: 1,
            name: "一个超级无敌非常长到一定会撞上右侧胶囊的测试昵称",
            senderTag: "群主",
            senderTagRole: "owner",
            isPremium: true,
            isVerified: true,
            nameColorHex: "#ff9d5c",
          },
          showAvatar: true,
          forwardedFrom: "Telegram 频道",
          viaBot: "gif",
          text: text1,
          entities: [
            { offset: 0, length: "这是一段引用内容".length, type: "blockquote" },
            { offset: text1.indexOf("const"), length: "const ok = true;".length, type: "pre" },
          ],
          timestampText: "16:02",
        },
        {
          sender: { id: 1, name: "同一发送者", nameColorHex: "#ff9d5c" },
          showAvatar: false,
          text: "连发第二条带视频和反应胶囊",
          media: videoThumb,
          isVideoMedia: true,
          mediaDurationSec: 75,
          timestampText: "已编辑 16:03",
          reactions: [
            { emoji: "🔥", count: 12, chosen: true },
            { emoji: "🤡", count: 3, chosen: false },
          ],
        },
      ],
      { theme: "dark", emojiCacheDir: emojiDir }
    );

    const meta = await sharp(webp).metadata();
    assert.equal(meta.format, "webp");
    assert.ok(meta.width && meta.width <= 512);
    assert.ok(meta.height && meta.height <= 512);

    // Verify TG Night Blue (#182533) bubble background pixels are present.
    const { data } = await sharp(webp).raw().toBuffer({ resolveWithObject: true });
    let hasNightBlue = false;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] > 200 && Math.abs(data[i] - 0x18) <= 2 && Math.abs(data[i + 1] - 0x25) <= 2 && Math.abs(data[i + 2] - 0x33) <= 2) {
        hasNightBlue = true;
        break;
      }
    }
    assert.ok(hasNightBlue, "expected TG Night Blue (#182533) bubble pixels");
  } finally {
    fs.rmSync(emojiDir, { recursive: true, force: true });
  }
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
