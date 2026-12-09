import axios from "axios";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

export type QuoteTheme = "dark" | "light";

export interface QuoteEntity {
  offset: number;
  length: number;
  type:
    | "bold"
    | "italic"
    | "underline"
    | "strikethrough"
    | "code"
    | "pre"
    | "text_url"
    | "url"
    | "mention"
    | "hashtag"
    | "cashtag"
    | "bot_command"
    | "email"
    | "phone_number"
    | "spoiler"
    | "custom_emoji"
    | "text";
  customEmojiId?: string;
}

export interface QuoteReplyBlock {
  name: string;
  text: string;
  entities?: QuoteEntity[];
  chatId?: number;
}

export interface QuoteSender {
  id: number;
  name: string;
  firstName?: string;
  lastName?: string;
  avatar?: Buffer;
  senderTag?: string;
  senderTagRole?: "owner" | "admin" | "member";
  isPremium?: boolean;
  isVerified?: boolean;
  statusEmojiId?: string;
}

export interface QuoteMessageInput {
  sender: QuoteSender;
  showAvatar: boolean;
  text: string;
  entities?: QuoteEntity[];
  media?: Buffer;
  isStandaloneSticker?: boolean;
  reply?: QuoteReplyBlock;
}

export interface RenderQuoteOptions {
  theme?: QuoteTheme;
  emojiCacheDir?: string;
  signal?: AbortSignal;
  customEmojis?: Map<string, Buffer>;
}

interface StyleMask {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
  code: boolean;
  link: boolean;
  spoiler: boolean;
  customEmojiId?: string;
}

interface TextSegment {
  kind: "text" | "emoji" | "custom_emoji";
  text: string;
  style: StyleMask;
  width: number;
  customEmojiId?: string;
}

interface MeasuredLine {
  segments: TextSegment[];
  width: number;
}

interface ThemePalette {
  bubbleBg: string;
  text: string;
  subText: string;
  link: string;
  codeBg: string;
  codeText: string;
  replyBg: string;
  replyAccent: string;
  spoilerBg: string;
  tagMemberText: string;
  tagMemberBg: string;
  tagAdminText: string;
  tagAdminBg: string;
  tagOwnerText: string;
  tagOwnerBg: string;
}

const PALETTES: Record<QuoteTheme, ThemePalette> = {
  dark: {
    bubbleBg: "#1b1429",
    text: "#f4f2f8",
    subText: "#9f97b5",
    link: "#6ab3f3",
    codeBg: "#2c2342",
    codeText: "#e8dff8",
    replyBg: "rgba(106, 179, 243, 0.12)",
    replyAccent: "#6ab3f3",
    spoilerBg: "#494063",
    tagMemberText: "#96a2ae",
    tagMemberBg: "rgba(150, 162, 174, 0.13)",
    tagAdminText: "#4eb368",
    tagAdminBg: "rgba(78, 179, 104, 0.14)",
    tagOwnerText: "#9268c5",
    tagOwnerBg: "rgba(146, 104, 197, 0.15)",
  },
  light: {
    bubbleBg: "#ffffff",
    text: "#18181b",
    subText: "#71717a",
    link: "#168acd",
    codeBg: "#f1f2f6",
    codeText: "#27272a",
    replyBg: "rgba(22, 138, 205, 0.10)",
    replyAccent: "#168acd",
    spoilerBg: "#d4d4d8",
    tagMemberText: "#64748b",
    tagMemberBg: "rgba(100, 116, 139, 0.10)",
    tagAdminText: "#239a4b",
    tagAdminBg: "rgba(35, 154, 75, 0.10)",
    tagOwnerText: "#7c3aed",
    tagOwnerBg: "rgba(124, 58, 237, 0.10)",
  },
};

// Telegram 7-color name palette for dark/light readability.
const NAME_COLORS_DARK = ["#ff8882", "#ffd06b", "#b694f6", "#7be085", "#6be0dd", "#73b9ff", "#f691c7"];
const NAME_COLORS_LIGHT = ["#d64541", "#c97a16", "#7b4fe0", "#229a47", "#14999b", "#1d74d6", "#c43f8e"];

const STICKER_MAX_WIDTH = 512;
const AVATAR_SIZE = 54;
const AVATAR_GAP = 10;
const BUBBLE_X = AVATAR_SIZE + AVATAR_GAP;
const MAX_BUBBLE_WIDTH = STICKER_MAX_WIDTH - BUBBLE_X;
const PAD_X = 16;
const PAD_Y = 14;
const MAX_CONTENT_WIDTH = MAX_BUBBLE_WIDTH - PAD_X * 2;
const NAME_FONT_SIZE = 20;
const BODY_FONT_SIZE = 23;
const BODY_LINE_HEIGHT = 32;
const BLANK_LINE_HEIGHT = 16;
const REPLY_FONT_SIZE = 18;
const REPLY_LINE_HEIGHT = 24;
const TAG_FONT_SIZE = 15;
const TAG_PAD_X = 10;
const TAG_PILL_HEIGHT = 24;
const STATUS_ICON_SIZE = 20;

const FONT_SANS = "Noto Sans, Noto Sans CJK SC, DejaVu Sans, Noto Sans Math, Noto Sans Symbols2, STIXGeneral, Symbola, sans-serif";
const FONT_MONO = "Noto Sans Mono, DejaVu Sans Mono, Noto Sans CJK SC, Noto Sans Math, Symbola, monospace";
const CJK_OR_FULLWIDTH_RE = /[\u1100-\u11FF\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFE10-\uFE6F\uFF01-\uFF60\uFFE0-\uFFE6]/;
const EMOJI_RE = /\p{Extended_Pictographic}/u;
type SegmenterLike = { segment(input: string): Iterable<{ segment: string }> };
const IntlSegmenterCtor = (Intl as unknown as {
  Segmenter?: new (locale: string, opts: { granularity: "grapheme" }) => SegmenterLike;
}).Segmenter;
const GRAPHEME_SEGMENTER = typeof IntlSegmenterCtor === "function"
  ? new IntlSegmenterCtor("zh", { granularity: "grapheme" })
  : undefined;

const memEmojiCache = new Map<string, Buffer | null>();

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const reason = signal.reason;
    if (reason instanceof Error) throw reason;
    const err = new Error(typeof reason === "string" && reason ? reason : "Quote rendering aborted");
    err.name = "AbortError";
    throw err;
  }
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function splitGraphemes(text: string): string[] {
  if (!text) return [];
  if (GRAPHEME_SEGMENTER) {
    return Array.from(GRAPHEME_SEGMENTER.segment(text), (s) => s.segment);
  }
  return Array.from(text);
}

function isEmojiGrapheme(grapheme: string): boolean {
  return EMOJI_RE.test(grapheme);
}

function senderColor(senderId: number, theme: QuoteTheme): string {
  const palette = theme === "dark" ? NAME_COLORS_DARK : NAME_COLORS_LIGHT;
  const idx = Math.abs(Math.trunc(senderId || 0)) % palette.length;
  return palette[idx];
}

function charWidth(ch: string, fontSize: number, bold: boolean, mono: boolean): number {
  if (isEmojiGrapheme(ch)) return fontSize * 1.15;
  if (CJK_OR_FULLWIDTH_RE.test(ch)) return fontSize * 1.20;
  const cp = ch.codePointAt(0) ?? 0;
  // Mathematical Alphanumeric Symbols (fancy/script/fraktur/double-struck) & enclosed/symbol blocks.
  if (cp >= 0x1d400 && cp <= 0x1d7ff) return fontSize * 0.62;
  if ((cp >= 0x2460 && cp <= 0x27bf) || (cp >= 0x1f100 && cp <= 0x1f1ff)) return fontSize * 0.95;
  if (mono) return fontSize * 0.60;
  if (ch === " ") return fontSize * 0.27;
  if ("ilI.,:;!'|`".includes(ch)) return fontSize * 0.28;
  if ("fjrt()-[]{}".includes(ch)) return fontSize * 0.38;
  if ("MWwm@%#&".includes(ch)) return fontSize * 0.90;
  if (ch >= "A" && ch <= "Z") return fontSize * (bold ? 0.68 : 0.64);
  return fontSize * (bold ? 0.60 : 0.56);
}

function measureString(text: string, fontSize: number, bold = false, mono = false): number {
  let w = 0;
  for (const g of splitGraphemes(text)) {
    w += charWidth(g, fontSize, bold, mono);
  }
  return w;
}

function emojiToCodepointCandidates(grapheme: string): string[] {
  const cps: string[] = [];
  for (const ch of grapheme) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined) cps.push(cp.toString(16));
  }
  const withFe0f = cps.join("-");
  const withoutFe0f = cps.filter((c) => c !== "fe0f").join("-");
  return withoutFe0f && withoutFe0f !== withFe0f ? [withoutFe0f, withFe0f] : [withFe0f];
}

async function fetchEmojiPng(grapheme: string, cacheDir: string, signal?: AbortSignal): Promise<Buffer | undefined> {
  const candidates = emojiToCodepointCandidates(grapheme);
  for (const code of candidates) {
    if (!code) continue;
    if (memEmojiCache.has(code)) {
      const hit = memEmojiCache.get(code);
      if (hit) return hit;
      continue;
    }
    const filePath = path.join(cacheDir, `${code}.png`);
    if (fs.existsSync(filePath)) {
      try {
        const buf = fs.readFileSync(filePath);
        if (buf.length > 0) {
          memEmojiCache.set(code, buf);
          return buf;
        }
      } catch {
        // Ignore corrupt cache and retry fetch.
      }
    }
  }

  for (const code of candidates) {
    if (!code) continue;
    throwIfAborted(signal);
    const urls = [
      `https://cdn.jsdelivr.net/npm/emoji-datasource-apple@15.1.2/img/apple/64/${code}.png`,
      `https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/${code}.png`,
    ];
    for (const url of urls) {
      try {
        const res = await axios.get<ArrayBuffer>(url, {
          responseType: "arraybuffer",
          timeout: 3000,
          signal,
        });
        const buf = Buffer.from(res.data);
        if (buf.length > 0) {
          fs.mkdirSync(cacheDir, { recursive: true });
          fs.writeFileSync(filePathFor(cacheDir, code), buf);
          memEmojiCache.set(code, buf);
          return buf;
        }
      } catch (err) {
        if (signal?.aborted) throwIfAborted(signal);
      }
    }
    memEmojiCache.set(code, null);
  }
  return undefined;
}

function filePathFor(cacheDir: string, code: string): string {
  return path.join(cacheDir, `${code}.png`);
}

function buildStyleAtOffsets(textLen: number, entities: QuoteEntity[]): StyleMask[] {
  const styles: StyleMask[] = Array.from({ length: textLen }, () => ({
    bold: false,
    italic: false,
    underline: false,
    strikethrough: false,
    code: false,
    link: false,
    spoiler: false,
  }));

  for (const entity of entities) {
    const start = Math.max(0, entity.offset);
    const end = Math.min(textLen, entity.offset + entity.length);
    for (let i = start; i < end; i++) {
      const s = styles[i];
      switch (entity.type) {
        case "bold": s.bold = true; break;
        case "italic": s.italic = true; break;
        case "underline": s.underline = true; break;
        case "strikethrough": s.strikethrough = true; break;
        case "code":
        case "pre": s.code = true; break;
        case "text_url":
        case "url":
        case "mention":
        case "hashtag":
        case "cashtag":
        case "bot_command":
        case "email":
        case "phone_number": s.link = true; break;
        case "spoiler": s.spoiler = true; break;
        case "custom_emoji":
          if (entity.customEmojiId) s.customEmojiId = entity.customEmojiId;
          break;
      }
    }
  }
  return styles;
}

function sameStyle(a: StyleMask, b: StyleMask): boolean {
  return (
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.strikethrough === b.strikethrough &&
    a.code === b.code &&
    a.link === b.link &&
    a.spoiler === b.spoiler &&
    a.customEmojiId === b.customEmojiId
  );
}

const LINE_START_FORBIDDEN_RE = /^[，。！？；：、）》」』”’,.!?;:\])}]$/;
const TOKEN_BREAK_CHAR_RE = /[\/\-_.?&=+#]/;

/** Tokenize text + entities into wrapped lines preserving UTF-16 alignment and full sticker width. */
function layoutTextLines(
  text: string,
  entities: QuoteEntity[],
  fontSize: number,
  maxWidth: number
): MeasuredLine[] {
  if (!text) return [];
  const styles = buildStyleAtOffsets(text.length, entities);
  const result: MeasuredLine[] = [];
  const rawLines = text.split(/\r?\n/);

  let utf16Cursor = 0;
  for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx++) {
    const rawLine = rawLines[lineIdx];
    const lineStartOffset = utf16Cursor;
    utf16Cursor += rawLine.length;
    if (lineIdx < rawLines.length - 1) {
      utf16Cursor += text[utf16Cursor] === "\r" && text[utf16Cursor + 1] === "\n" ? 2 : 1;
    }

    if (!rawLine) {
      result.push({ segments: [], width: 0 });
      continue;
    }

    const graphemes = splitGraphemes(rawLine);
    interface Unit {
      kind: "text" | "emoji" | "custom_emoji";
      text: string;
      style: StyleMask;
      width: number;
      customEmojiId?: string;
    }

    const units: Unit[] = [];
    let localOffset = 0;
    let wordBuf = "";
    let wordWidth = 0;
    let wordStyle: StyleMask | null = null;

    const flushWord = () => {
      if (!wordBuf || !wordStyle) return;
      units.push({ kind: "text", text: wordBuf, style: wordStyle, width: wordWidth });
      wordBuf = "";
      wordWidth = 0;
      wordStyle = null;
    };

    for (const g of graphemes) {
      const style = styles[lineStartOffset + localOffset] ?? {
        bold: false, italic: false, underline: false, strikethrough: false, code: false, link: false, spoiler: false,
      };
      localOffset += g.length;

      if (style.customEmojiId) {
        flushWord();
        const prev = units[units.length - 1];
        if (prev?.kind === "custom_emoji" && prev.customEmojiId === style.customEmojiId) {
          continue;
        }
        units.push({
          kind: "custom_emoji",
          text: g,
          style,
          width: fontSize * 1.18,
          customEmojiId: style.customEmojiId,
        });
        continue;
      }

      if (isEmojiGrapheme(g)) {
        flushWord();
        units.push({ kind: "emoji", text: g, style, width: fontSize * 1.15 });
        continue;
      }

      const w = charWidth(g, fontSize, style.bold, style.code);
      if (CJK_OR_FULLWIDTH_RE.test(g) || g === " " || g === "\t") {
        flushWord();
        units.push({ kind: "text", text: g === "\t" ? "  " : g, style, width: w });
        continue;
      }

      if (wordStyle && sameStyle(wordStyle, style) && wordWidth + w <= maxWidth) {
        wordBuf += g;
        wordWidth += w;
        if (TOKEN_BREAK_CHAR_RE.test(g)) flushWord();
      } else {
        flushWord();
        wordBuf = g;
        wordWidth = w;
        wordStyle = style;
        if (TOKEN_BREAK_CHAR_RE.test(g)) flushWord();
      }
    }
    flushWord();

    // Pack units into wrapped lines up to `maxWidth`.
    let currentSegments: TextSegment[] = [];
    let currentWidth = 0;

    const pushLine = () => {
      while (currentSegments.length > 0) {
        const last = currentSegments[currentSegments.length - 1];
        if (last.kind === "text" && last.text.trim() === "") {
          currentWidth -= last.width;
          currentSegments.pop();
        } else {
          break;
        }
      }
      result.push({ segments: currentSegments, width: Math.max(0, currentWidth) });
      currentSegments = [];
      currentWidth = 0;
    };

    const appendSegment = (seg: TextSegment) => {
      const prev = currentSegments[currentSegments.length - 1];
      if (prev && prev.kind === "text" && seg.kind === "text" && sameStyle(prev.style, seg.style)) {
        prev.text += seg.text;
        prev.width += seg.width;
      } else {
        currentSegments.push(seg);
      }
      currentWidth += seg.width;
    };

    for (const unit of units) {
      if (unit.kind === "text" && unit.text === " " && currentSegments.length === 0) {
        continue;
      }
      if (currentWidth > 0 && currentWidth + unit.width > maxWidth) {
        // Keep closing/trailing punctuation attached to the current line when it barely overflows.
        if (unit.kind === "text" && LINE_START_FORBIDDEN_RE.test(unit.text) && currentWidth + unit.width <= maxWidth + fontSize * 0.45) {
          appendSegment({ kind: "text", text: unit.text, style: unit.style, width: unit.width });
          pushLine();
          continue;
        }
        // If an ASCII word/token overflows the end of the line, wrap it cleanly onto the next line.
        pushLine();
        if (unit.kind === "text" && unit.text === " ") continue;
      }
      if (unit.kind === "text" && unit.width > maxWidth) {
        for (const ch of splitGraphemes(unit.text)) {
          const cw = charWidth(ch, fontSize, unit.style.bold, unit.style.code);
          if (currentWidth > 0 && currentWidth + cw > maxWidth) pushLine();
          appendSegment({ kind: "text", text: ch, style: unit.style, width: cw });
        }
      } else {
        appendSegment({
          kind: unit.kind,
          text: unit.text,
          style: unit.style,
          width: unit.width,
          customEmojiId: unit.customEmojiId,
        });
      }
    }
    if (currentSegments.length > 0 || result.length === 0) {
      pushLine();
    }
  }

  return result;
}

async function prepareAvatar(avatar: Buffer | undefined, sender: QuoteSender, theme: QuoteTheme): Promise<Buffer> {
  const mask = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${AVATAR_SIZE}" height="${AVATAR_SIZE}"><circle cx="${AVATAR_SIZE / 2}" cy="${AVATAR_SIZE / 2}" r="${AVATAR_SIZE / 2}" fill="#fff"/></svg>`
  );
  if (avatar && avatar.length > 0) {
    try {
      return await sharp(avatar)
        .resize(AVATAR_SIZE, AVATAR_SIZE, { fit: "cover" })
        .composite([{ input: mask, blend: "dest-in" }])
        .png()
        .toBuffer();
    } catch {
      // Fall back to initial badge when profile photo cannot be decoded.
    }
  }

  const label = splitGraphemes((sender.firstName || sender.name || "?").trim())[0]?.toUpperCase() || "?";
  const bg = senderColor(sender.id, theme);
  const svg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${AVATAR_SIZE}" height="${AVATAR_SIZE}">` +
      `<circle cx="${AVATAR_SIZE / 2}" cy="${AVATAR_SIZE / 2}" r="${AVATAR_SIZE / 2}" fill="${bg}"/>` +
      `<text x="${AVATAR_SIZE / 2}" y="${AVATAR_SIZE / 2 + 9}" text-anchor="middle" font-family="${FONT_SANS}" font-size="25" font-weight="700" fill="#ffffff">${escapeXml(label)}</text>` +
    `</svg>`
  );
  return sharp(svg).png().toBuffer();
}

async function prepareMedia(
  media: Buffer,
  maxW: number,
  maxH: number,
  isSticker: boolean
): Promise<{ png: Buffer; width: number; height: number } | undefined> {
  try {
    const trimmed = isSticker ? await sharp(media, { animated: false }).trim().toBuffer() : media;
    const resized = await sharp(trimmed, { animated: false })
      .resize(maxW, maxH, { fit: "inside", withoutEnlargement: true })
      .png()
      .toBuffer({ resolveWithObject: true });

    const { width, height } = resized.info;
    if (isSticker) {
      return { png: resized.data, width, height };
    }
    const radius = 10;
    const roundMask = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect x="0" y="0" width="${width}" height="${height}" rx="${radius}" ry="${radius}" fill="#fff"/></svg>`
    );
    const rounded = await sharp(resized.data)
      .composite([{ input: roundMask, blend: "dest-in" }])
      .png()
      .toBuffer();
    return { png: rounded, width, height };
  } catch {
    return undefined;
  }
}

/** Render one or more Telegram messages into a transparent WebP sticker locally via sharp + SVG. */
export async function renderQuoteSticker(
  messages: QuoteMessageInput[],
  options?: RenderQuoteOptions
): Promise<Buffer> {
  const theme: QuoteTheme = options?.theme === "light" ? "light" : "dark";
  const palette = PALETTES[theme];
  const cacheDir = options?.emojiCacheDir ?? path.join(process.cwd(), "assets", "yvlu", "emoji");
  const signal = options?.signal;

  throwIfAborted(signal);
  if (messages.length === 0) throw new Error("没有可渲染的消息");

  // Single standalone sticker mode: small header bubble + crisp sticker below.
  if (messages.length === 1 && messages[0].isStandaloneSticker && messages[0].media) {
    const single = messages[0];
    const headerOnly: QuoteMessageInput = { ...single, media: undefined, isStandaloneSticker: false, text: "" };
    const headerBuf = await renderQuoteSticker([headerOnly], options);
    throwIfAborted(signal);
    const headerTrim = await sharp(headerBuf).trim().png().toBuffer({ resolveWithObject: true });
    const stickerResized = await sharp(single.media, { animated: false })
      .trim()
      .resize(384, 384, { fit: "inside", withoutEnlargement: true })
      .png()
      .toBuffer({ resolveWithObject: true });

    const width = Math.min(STICKER_MAX_WIDTH, Math.max(headerTrim.info.width, stickerResized.info.width));
    const height = headerTrim.info.height + 8 + stickerResized.info.height;
    const combined = await sharp({
      create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .composite([
        { input: headerTrim.data, left: Math.floor((width - headerTrim.info.width) / 2), top: 0 },
        { input: stickerResized.data, left: Math.floor((width - stickerResized.info.width) / 2), top: headerTrim.info.height + 8 },
      ])
      .png()
      .toBuffer();

    return sharp(combined)
      .resize(STICKER_MAX_WIDTH, STICKER_MAX_WIDTH, { fit: "inside", withoutEnlargement: true })
      .webp({ lossless: true, effort: 4 })
      .toBuffer();
  }

function renderVerifiedSvg(x: number, y: number, size: number): string {
  const s = size / 24;
  return (
    `<g transform="translate(${x.toFixed(1)}, ${y.toFixed(1)}) scale(${s.toFixed(4)})">` +
      `<path d="M12 2l2.35 1.8 2.9-.45 1.2 2.68 2.68 1.2-.45 2.9L22 12l-1.32 2.87.45 2.9-2.68 1.2-1.2 2.68-2.9-.45L12 22l-2.35-1.8-2.9.45-1.2-2.68-2.68-1.2.45-2.9L2 12l1.32-2.87-.45-2.9 2.68-1.2 1.2-2.68 2.9.45z" fill="#3390ec"/>` +
      `<path d="M10.2 15.6l-3.2-3.2 1.4-1.4 1.8 1.8 4.9-4.9 1.4 1.4z" fill="#ffffff"/>` +
    `</g>`
  );
}

function renderPremiumStarSvg(x: number, y: number, size: number, gradId: string): string {
  const s = size / 24;
  return (
    `<g transform="translate(${x.toFixed(1)}, ${y.toFixed(1)}) scale(${s.toFixed(4)})">` +
      `<polygon points="12,2.8 14.65,8.86 21.2,9.5 16.28,13.89 17.7,20.3 12,17 6.3,20.3 7.72,13.89 2.8,9.5 9.35,8.86" ` +
        `fill="url(#${gradId})" stroke="url(#${gradId})" stroke-width="2.2" stroke-linejoin="round"/>` +
    `</g>`
  );
}

interface PreparedBlock {
    msg: QuoteMessageInput;
    avatarPng?: Buffer;
    mediaObj?: { png: Buffer; width: number; height: number };
    nameText: string;
    nameWidth: number;
    hasVerified: boolean;
    hasStatusBadge: boolean;
    statusEmojiId?: string;
    hasPremiumStar: boolean;
    tagText?: string;
    tagPillWidth: number;
    replyName?: string;
    replyTextLines: MeasuredLine[];
    bodyLines: MeasuredLine[];
    bubbleWidth: number;
    bubbleHeight: number;
    topY: number;
  }

  const emojiNeeded = new Set<string>();
  const collectEmojis = (lines: MeasuredLine[]) => {
    for (const line of lines) {
      for (const seg of line.segments) {
        if (seg.kind === "emoji") emojiNeeded.add(seg.text);
      }
    }
  };

  const blocks: PreparedBlock[] = [];
  let cursorY = 0;

  for (let i = 0; i < messages.length; i++) {
    throwIfAborted(signal);
    const m = messages[i];
    const gap = i === 0 ? 0 : m.showAvatar ? 10 : 5;
    cursorY += gap;

    const avatarPng = m.showAvatar ? await prepareAvatar(m.sender.avatar, m.sender, theme) : undefined;
    const mediaObj = m.media ? await prepareMedia(m.media, MAX_CONTENT_WIDTH, 280, false) : undefined;

    const nameText = m.showAvatar ? (m.sender.name || [m.sender.firstName, m.sender.lastName].filter(Boolean).join(" ") || "Unknown") : "";
    const nameWidth = nameText ? measureString(nameText, NAME_FONT_SIZE, true, false) : 0;
    const hasVerified = Boolean(m.showAvatar && m.sender.isVerified);
    const statusEmojiId = m.showAvatar ? m.sender.statusEmojiId : undefined;
    const hasStatusIcon = Boolean(statusEmojiId && options?.customEmojis?.has(statusEmojiId));
    const hasPremiumStar = Boolean(m.showAvatar && !hasStatusIcon && m.sender.isPremium);
    const hasStatusBadge = hasStatusIcon || hasPremiumStar;
    const badgeWidth = (hasVerified ? STATUS_ICON_SIZE + 6 : 0) + (hasStatusBadge ? STATUS_ICON_SIZE + 6 : 0);

    const tagText = m.showAvatar ? m.sender.senderTag : undefined;
    const tagPillWidth = tagText ? Math.ceil(measureString(tagText, TAG_FONT_SIZE, true, false) + TAG_PAD_X * 2) : 0;

    let replyName: string | undefined;
    let replyTextLines: MeasuredLine[] = [];
    if (m.reply && (m.reply.text || m.reply.name)) {
      replyName = m.reply.name || "Unknown";
      const wrappedReply = layoutTextLines(m.reply.text || "", m.reply.entities ?? [], REPLY_FONT_SIZE, MAX_CONTENT_WIDTH - 16);
      replyTextLines = wrappedReply.slice(0, 1);
      if (wrappedReply.length > 1 && replyTextLines[0]) {
        replyTextLines[0].segments.push({
          kind: "text",
          text: "…",
          style: { bold: false, italic: false, underline: false, strikethrough: false, code: false, link: false, spoiler: false },
          width: REPLY_FONT_SIZE * 0.8,
        });
        replyTextLines[0].width += REPLY_FONT_SIZE * 0.8;
      }
    }

    const bodyLines = layoutTextLines(m.text, m.entities ?? [], BODY_FONT_SIZE, MAX_CONTENT_WIDTH);
    collectEmojis(bodyLines);
    collectEmojis(replyTextLines);

    const hasWrappedBody = Boolean(m.text && bodyLines.length > m.text.split(/\r?\n/).length);
    const headerWidth = m.showAvatar ? nameWidth + badgeWidth + (tagPillWidth ? 16 + tagPillWidth : 0) : 0;
    const replyWidth = replyName
      ? Math.max(measureString(replyName, REPLY_FONT_SIZE, true, false), replyTextLines[0]?.width ?? 0) + 20
      : 0;
    const bodyMaxWidth = hasWrappedBody
      ? MAX_CONTENT_WIDTH
      : bodyLines.reduce((max, l) => Math.max(max, l.width), 0);
    const mediaW = mediaObj?.width ?? 0;
    const contentWidth = Math.min(MAX_CONTENT_WIDTH, Math.max(headerWidth, replyWidth, bodyMaxWidth, mediaW, 120));
    const bubbleWidth = Math.max(156, Math.ceil(contentWidth + PAD_X * 2));

    let bubbleHeight = PAD_Y * 2;
    if (m.showAvatar) bubbleHeight += Math.max(NAME_FONT_SIZE + 4, TAG_PILL_HEIGHT) + 6;
    if (replyName) bubbleHeight += 48 + (mediaObj || bodyLines.length ? 8 : 0);
    if (mediaObj) bubbleHeight += mediaObj.height + (bodyLines.length ? 8 : 0);
    if (bodyLines.length > 0) {
      for (const line of bodyLines) {
        bubbleHeight += line.segments.length === 0 ? BLANK_LINE_HEIGHT : BODY_LINE_HEIGHT;
      }
    }
    if (!m.showAvatar && !replyName && !mediaObj && bodyLines.length === 0) {
      bubbleHeight += BODY_LINE_HEIGHT;
    }

    blocks.push({
      msg: m,
      avatarPng,
      mediaObj,
      nameText,
      nameWidth,
      hasVerified,
      hasStatusBadge,
      statusEmojiId: hasStatusIcon ? statusEmojiId : undefined,
      hasPremiumStar,
      tagText,
      tagPillWidth,
      replyName,
      replyTextLines,
      bodyLines,
      bubbleWidth,
      bubbleHeight: Math.ceil(bubbleHeight),
      topY: cursorY,
    });
    cursorY += Math.ceil(bubbleHeight);
  }

  // Fetch needed emoji PNGs in parallel with short timeout & signal.
  const emojiPngs = new Map<string, Buffer>();
  await Promise.all(
    Array.from(emojiNeeded).map(async (emoji) => {
      const buf = await fetchEmojiPng(emoji, cacheDir, signal);
      if (buf) emojiPngs.set(emoji, buf);
    })
  );
  throwIfAborted(signal);

  const totalHeight = Math.max(AVATAR_SIZE, cursorY + 4);
  const maxRight = blocks.reduce((max, b) => Math.max(max, BUBBLE_X + b.bubbleWidth), BUBBLE_X + 120);
  const totalWidth = Math.min(STICKER_MAX_WIDTH, Math.ceil(maxRight));

  // Synchronous buffer map for pre-resized emoji & custom emoji icons.
  const resizedCache = new Map<string, { buf: Buffer; w: number; h: number }>();
  const emojiSize = Math.round(BODY_FONT_SIZE * 1.1);
  const replyEmojiSize = Math.round(REPLY_FONT_SIZE * 1.1);
  for (const [emoji, buf] of emojiPngs.entries()) {
    resizedCache.set(`e:${emoji}:${emojiSize}`, {
      buf: await sharp(buf).resize(emojiSize, emojiSize).png().toBuffer(),
      w: emojiSize,
      h: emojiSize,
    });
    resizedCache.set(`e:${emoji}:${replyEmojiSize}`, {
      buf: await sharp(buf).resize(replyEmojiSize, replyEmojiSize).png().toBuffer(),
      w: replyEmojiSize,
      h: replyEmojiSize,
    });
  }
  if (options?.customEmojis) {
    for (const [id, buf] of options.customEmojis.entries()) {
      try {
        resizedCache.set(`c:${id}:${emojiSize}`, {
          buf: await sharp(buf, { animated: false }).resize(emojiSize, emojiSize).png().toBuffer(),
          w: emojiSize,
          h: emojiSize,
        });
        resizedCache.set(`c:${id}:${STATUS_ICON_SIZE}`, {
          buf: await sharp(buf, { animated: false }).resize(STATUS_ICON_SIZE, STATUS_ICON_SIZE).png().toBuffer(),
          w: STATUS_ICON_SIZE,
          h: STATUS_ICON_SIZE,
        });
      } catch {
        // Fallback to plain emoji character if custom emoji fails to decode.
      }
    }
  }

  const svgParts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="${totalHeight}">` +
      `<defs><linearGradient id="tgPremiumGrad" x1="0%" y1="0%" x2="100%" y2="100%">` +
      `<stop offset="0%" stop-color="#60a5fa"/><stop offset="50%" stop-color="#8b5cf6"/><stop offset="100%" stop-color="#d946ef"/>` +
      `</linearGradient></defs>`,
  ];
  const composites: sharp.OverlayOptions[] = [];

  const pushComposite = (input: Buffer, left: number, top: number, w: number, h: number) => {
    const lx = Math.round(left);
    const ty = Math.round(top);
    if (lx < 0 || ty < 0 || lx + w > totalWidth || ty + h > totalHeight) return;
    composites.push({ input, left: lx, top: ty });
  };

  const renderLines = (
    lines: MeasuredLine[],
    startX: number,
    startY: number,
    fontSize: number,
    lineHeight: number,
    defaultFill: string
  ) => {
    let cursorLineY = startY;
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      if (line.segments.length === 0) {
        cursorLineY += BLANK_LINE_HEIGHT;
        continue;
      }
      let x = startX;
      const baselineY = cursorLineY + fontSize;
      cursorLineY += lineHeight;

      for (const seg of line.segments) {
        if (seg.kind === "custom_emoji" && seg.customEmojiId) {
          const entry = resizedCache.get(`c:${seg.customEmojiId}:${emojiSize}`);
          if (entry) {
            pushComposite(entry.buf, x, baselineY - fontSize * 0.92, entry.w, entry.h);
            x += seg.width;
            continue;
          }
        }
        if (seg.kind === "emoji") {
          const targetSize = Math.round(fontSize * 1.1);
          const entry = resizedCache.get(`e:${seg.text}:${targetSize}`);
          if (entry) {
            pushComposite(entry.buf, x, baselineY - fontSize * 0.9, entry.w, entry.h);
            x += seg.width;
            continue;
          }
        }

        const fill = seg.style.link ? palette.link : seg.style.code ? palette.codeText : defaultFill;
        const family = seg.style.code ? FONT_MONO : FONT_SANS;
        const weight = seg.style.bold ? "700" : "400";
        const fontStyle = seg.style.italic ? "italic" : "normal";
        const deco = [
          seg.style.underline ? "underline" : "",
          seg.style.strikethrough ? "line-through" : "",
        ].filter(Boolean).join(" ");

        if (seg.style.code) {
          svgParts.push(
            `<rect x="${x.toFixed(1)}" y="${(baselineY - fontSize * 0.88).toFixed(1)}" width="${Math.max(4, seg.width).toFixed(1)}" height="${(fontSize * 1.12).toFixed(1)}" rx="4" fill="${palette.codeBg}"/>`
          );
        }
        if (seg.style.spoiler) {
          svgParts.push(
            `<rect x="${x.toFixed(1)}" y="${(baselineY - fontSize * 0.88).toFixed(1)}" width="${Math.max(4, seg.width).toFixed(1)}" height="${(fontSize * 1.12).toFixed(1)}" rx="4" fill="${palette.spoilerBg}"/>`
          );
        } else {
          svgParts.push(
            `<text x="${x.toFixed(1)}" y="${baselineY.toFixed(1)}" xml:space="preserve" font-family="${family}" font-size="${fontSize}" font-weight="${weight}" font-style="${fontStyle}"${deco ? ` text-decoration="${deco}"` : ""} fill="${fill}">${escapeXml(seg.text)}</text>`
          );
        }
        x += seg.width;
      }
    }
  };

  for (const b of blocks) {
    const bx = BUBBLE_X;
    const by = b.topY;

    if (b.avatarPng) {
      pushComposite(b.avatarPng, 0, by, AVATAR_SIZE, AVATAR_SIZE);
    }

    svgParts.push(
      `<rect x="${bx}" y="${by}" width="${b.bubbleWidth}" height="${b.bubbleHeight}" rx="20" ry="20" fill="${palette.bubbleBg}"/>`
    );

    let y = by + PAD_Y;
    const innerX = bx + PAD_X;

    if (b.msg.showAvatar) {
      const nameColor = senderColor(b.msg.sender.id, theme);
      const rowHeight = Math.max(NAME_FONT_SIZE + 4, TAG_PILL_HEIGHT);
      const nameBaselineY = y + Math.round((rowHeight + NAME_FONT_SIZE) / 2) - 2;
      const badgeTopY = y + Math.round((rowHeight - STATUS_ICON_SIZE) / 2);

      // Clip name slightly if right-aligned tag pill competes for narrow space.
      const maxNameEnd = b.tagText ? bx + b.bubbleWidth - PAD_X - b.tagPillWidth - 10 : bx + b.bubbleWidth - PAD_X;
      svgParts.push(
        `<text x="${innerX}" y="${nameBaselineY}" font-family="${FONT_SANS}" font-size="${NAME_FONT_SIZE}" font-weight="700" fill="${nameColor}">${escapeXml(b.nameText)}</text>`
      );

      let badgeX = Math.min(innerX + b.nameWidth + 6, maxNameEnd - (b.hasVerified || b.hasStatusBadge ? STATUS_ICON_SIZE : 0));
      if (b.hasVerified && badgeX + STATUS_ICON_SIZE <= maxNameEnd) {
        svgParts.push(renderVerifiedSvg(badgeX, badgeTopY, STATUS_ICON_SIZE));
        badgeX += STATUS_ICON_SIZE + 5;
      }
      if (b.statusEmojiId && badgeX + STATUS_ICON_SIZE <= maxNameEnd) {
        const statusIcon = resizedCache.get(`c:${b.statusEmojiId}:${STATUS_ICON_SIZE}`);
        if (statusIcon) {
          pushComposite(statusIcon.buf, badgeX, badgeTopY, statusIcon.w, statusIcon.h);
        }
      } else if (b.hasPremiumStar && badgeX + STATUS_ICON_SIZE <= maxNameEnd) {
        svgParts.push(renderPremiumStarSvg(badgeX, badgeTopY, STATUS_ICON_SIZE, "tgPremiumGrad"));
      }

      if (b.tagText) {
        const role = b.msg.sender.senderTagRole;
        const tagFill = role === "owner" ? palette.tagOwnerBg : role === "admin" ? palette.tagAdminBg : palette.tagMemberBg;
        const tagTextColor = role === "owner" ? palette.tagOwnerText : role === "admin" ? palette.tagAdminText : palette.tagMemberText;
        const pillX = bx + b.bubbleWidth - PAD_X - b.tagPillWidth;
        const pillY = y + Math.round((rowHeight - TAG_PILL_HEIGHT) / 2);
        const tagTextX = pillX + b.tagPillWidth / 2;
        const tagBaselineY = pillY + Math.round((TAG_PILL_HEIGHT + TAG_FONT_SIZE) / 2) - 2;
        svgParts.push(
          `<rect x="${pillX}" y="${pillY}" width="${b.tagPillWidth}" height="${TAG_PILL_HEIGHT}" rx="${TAG_PILL_HEIGHT / 2}" fill="${tagFill}"/>` +
          `<text x="${tagTextX}" y="${tagBaselineY}" text-anchor="middle" font-family="${FONT_SANS}" font-size="${TAG_FONT_SIZE}" font-weight="500" fill="${tagTextColor}">${escapeXml(b.tagText)}</text>`
        );
      }
      y += rowHeight + 6;
    }

    if (b.replyName) {
      const replyW = b.bubbleWidth - PAD_X * 2;
      svgParts.push(
        `<rect x="${innerX}" y="${y}" width="${replyW}" height="46" rx="7" fill="${palette.replyBg}"/>` +
        `<rect x="${innerX}" y="${y}" width="3.5" height="46" rx="1.75" fill="${palette.replyAccent}"/>` +
        `<text x="${innerX + 11}" y="${y + 18}" font-family="${FONT_SANS}" font-size="15" font-weight="700" fill="${palette.replyAccent}">${escapeXml(b.replyName)}</text>`
      );
      renderLines(b.replyTextLines, innerX + 11, y + 21, REPLY_FONT_SIZE, REPLY_LINE_HEIGHT, palette.text);
      y += 48 + (b.mediaObj || b.bodyLines.length ? 8 : 0);
    }

    if (b.mediaObj) {
      pushComposite(b.mediaObj.png, innerX, y, b.mediaObj.width, b.mediaObj.height);
      y += b.mediaObj.height + (b.bodyLines.length ? 8 : 0);
    }

    if (b.bodyLines.length > 0) {
      renderLines(b.bodyLines, innerX, y, BODY_FONT_SIZE, BODY_LINE_HEIGHT, palette.text);
    }
  }

  svgParts.push("</svg>");
  const basePng = await sharp(Buffer.from(svgParts.join("")), { density: 72 })
    .png()
    .toBuffer();

  const composed = composites.length > 0
    ? await sharp(basePng).composite(composites).png().toBuffer()
    : basePng;

  const pipeline = sharp(composed).resize(STICKER_MAX_WIDTH, STICKER_MAX_WIDTH, {
    fit: "inside",
    withoutEnlargement: true,
  });
  const lossless = await pipeline.clone().webp({ lossless: true, effort: 4 }).toBuffer();
  if (lossless.length <= 480 * 1024) return lossless;
  return pipeline.webp({ quality: 92, alphaQuality: 95 }).toBuffer();
}
