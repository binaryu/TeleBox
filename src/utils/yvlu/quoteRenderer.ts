import axios from "axios";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

export type QuoteTheme = "dark" | "purple" | "light";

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
    | "blockquote"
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
  accentColorHex?: string;
}

export interface QuoteReaction {
  emoji?: string;
  customEmojiId?: string;
  count: number;
  chosen?: boolean;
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
  nameColorHex?: string;
}

export interface QuoteMessageInput {
  sender: QuoteSender;
  showAvatar: boolean;
  text: string;
  entities?: QuoteEntity[];
  media?: Buffer;
  isStandaloneSticker?: boolean;
  isVideoMedia?: boolean;
  mediaDurationSec?: number;
  reply?: QuoteReplyBlock;
  forwardedFrom?: string;
  viaBot?: string;
  timestampText?: string;
  reactions?: QuoteReaction[];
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
  pre: boolean;
  blockquote: boolean;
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
  isPre: boolean;
  isBlockquote: boolean;
}

interface ThemePalette {
  bubbleBg: string;
  text: string;
  subText: string;
  link: string;
  codeBg: string;
  codeBlockBg: string;
  codeText: string;
  replyBg: string;
  replyAccent: string;
  blockquoteBg: string;
  blockquoteAccent: string;
  spoilerBg: string;
  tagMemberText: string;
  tagMemberBg: string;
  tagAdminText: string;
  tagAdminBg: string;
  tagOwnerText: string;
  tagOwnerBg: string;
  reactionBg: string;
  reactionChosenBg: string;
  reactionText: string;
  reactionChosenText: string;
}

const PALETTES: Record<QuoteTheme, ThemePalette> = {
  // Telegram Desktop Night Blue
  dark: {
    bubbleBg: "#182533",
    text: "#f5f7fa",
    subText: "#6c7f93",
    link: "#6ab3f3",
    codeBg: "#243447",
    codeBlockBg: "#131e2b",
    codeText: "#d8e6f5",
    replyBg: "rgba(106, 179, 243, 0.12)",
    replyAccent: "#6ab3f3",
    blockquoteBg: "rgba(106, 179, 243, 0.10)",
    blockquoteAccent: "#6ab3f3",
    spoilerBg: "#394a5c",
    tagMemberText: "#96a2ae",
    tagMemberBg: "rgba(150, 162, 174, 0.14)",
    tagAdminText: "#4eb368",
    tagAdminBg: "rgba(78, 179, 104, 0.15)",
    tagOwnerText: "#9268c5",
    tagOwnerBg: "rgba(146, 104, 197, 0.16)",
    reactionBg: "rgba(255, 255, 255, 0.08)",
    reactionChosenBg: "rgba(63, 150, 232, 0.30)",
    reactionText: "#a9bacb",
    reactionChosenText: "#ffffff",
  },
  // Classic quote purple theme
  purple: {
    bubbleBg: "#1b1429",
    text: "#f4f2f8",
    subText: "#9f97b5",
    link: "#6ab3f3",
    codeBg: "#2c2342",
    codeBlockBg: "#140f20",
    codeText: "#e8dff8",
    replyBg: "rgba(106, 179, 243, 0.12)",
    replyAccent: "#6ab3f3",
    blockquoteBg: "rgba(182, 148, 246, 0.12)",
    blockquoteAccent: "#b694f6",
    spoilerBg: "#494063",
    tagMemberText: "#96a2ae",
    tagMemberBg: "rgba(150, 162, 174, 0.13)",
    tagAdminText: "#4eb368",
    tagAdminBg: "rgba(78, 179, 104, 0.14)",
    tagOwnerText: "#9268c5",
    tagOwnerBg: "rgba(146, 104, 197, 0.15)",
    reactionBg: "rgba(255, 255, 255, 0.08)",
    reactionChosenBg: "rgba(146, 104, 197, 0.34)",
    reactionText: "#c5bddb",
    reactionChosenText: "#ffffff",
  },
  light: {
    bubbleBg: "#ffffff",
    text: "#18181b",
    subText: "#8e96a0",
    link: "#168acd",
    codeBg: "#f1f2f6",
    codeBlockBg: "#f5f7fa",
    codeText: "#27272a",
    replyBg: "rgba(22, 138, 205, 0.10)",
    replyAccent: "#168acd",
    blockquoteBg: "rgba(22, 138, 205, 0.08)",
    blockquoteAccent: "#168acd",
    spoilerBg: "#d4d4d8",
    tagMemberText: "#64748b",
    tagMemberBg: "rgba(100, 116, 139, 0.10)",
    tagAdminText: "#239a4b",
    tagAdminBg: "rgba(35, 154, 75, 0.10)",
    tagOwnerText: "#7c3aed",
    tagOwnerBg: "rgba(124, 58, 237, 0.10)",
    reactionBg: "rgba(0, 0, 0, 0.06)",
    reactionChosenBg: "rgba(22, 138, 205, 0.22)",
    reactionText: "#52525b",
    reactionChosenText: "#0f6ca3",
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
const PAD_Y = 12;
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
const META_FONT_SIZE = 15;
const TIME_FONT_SIZE = 14;
const REACTION_PILL_HEIGHT = 26;
const REACTION_ICON_SIZE = 16;
const REACTION_FONT_SIZE = 14;

const FONT_SANS = "Noto Sans, Noto Sans CJK SC, DejaVu Sans, Noto Sans Math, Noto Sans Symbols2, STIXGeneral, Symbola, sans-serif";
const FONT_MONO = "Noto Sans Mono, DejaVu Sans Mono, Noto Sans CJK SC, Noto Sans Math, Symbola, monospace";
const CJK_OR_FULLWIDTH_RE = /[\u1100-\u11FF\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFE10-\uFE6F\uFF01-\uFF60\uFFE0-\uFFE6]/;
const EMOJI_RE = /\p{Extended_Pictographic}/u;
const LINE_START_FORBIDDEN_RE = /^[，。！？；：、）》」』”’,.!?;:\])}]$/;
const TOKEN_BREAK_CHAR_RE = /[\/\-_.?&=+#]/;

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

function senderColor(sender: QuoteSender, theme: QuoteTheme): string {
  if (sender.nameColorHex) return sender.nameColorHex;
  const palette = theme === "light" ? NAME_COLORS_LIGHT : NAME_COLORS_DARK;
  const idx = Math.abs(Math.trunc(sender.id || 0)) % palette.length;
  return palette[idx];
}

function charWidth(ch: string, fontSize: number, bold: boolean, mono: boolean): number {
  if (isEmojiGrapheme(ch)) return fontSize * 1.12;
  if (CJK_OR_FULLWIDTH_RE.test(ch)) return fontSize * (bold ? 1.04 : 1.00);
  const cp = ch.codePointAt(0) ?? 0;
  if (cp >= 0x1d400 && cp <= 0x1d7ff) return fontSize * 0.58;
  if ((cp >= 0x2460 && cp <= 0x27bf) || (cp >= 0x1f100 && cp <= 0x1f1ff)) return fontSize * 0.95;
  if (mono) return fontSize * 0.60;
  if (ch === " ") return fontSize * 0.27;
  if ("ilI.,:;!'|`".includes(ch)) return fontSize * 0.28;
  if ("fjrt()-[]{}".includes(ch)) return fontSize * 0.38;
  if ("MWwm@%#&".includes(ch)) return fontSize * 0.90;
  if (ch >= "A" && ch <= "Z") return fontSize * (bold ? 0.68 : 0.64);
  return fontSize * (bold ? 0.59 : 0.56);
}

function measureString(text: string, fontSize: number, bold = false, mono = false): number {
  let w = 0;
  for (const g of splitGraphemes(text)) {
    w += charWidth(g, fontSize, bold, mono);
  }
  return w;
}

function truncateToWidth(text: string, maxWidth: number, fontSize: number, bold = false): { text: string; width: number } {
  const fullW = measureString(text, fontSize, bold, false);
  if (fullW <= maxWidth) return { text, width: fullW };
  const ellipsisW = measureString("…", fontSize, bold, false);
  const budget = Math.max(0, maxWidth - ellipsisW);
  let out = "";
  let w = 0;
  for (const g of splitGraphemes(text)) {
    const gw = charWidth(g, fontSize, bold, false);
    if (w + gw > budget) break;
    out += g;
    w += gw;
  }
  return { text: out ? `${out}…` : "…", width: w + ellipsisW };
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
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
      } catch {}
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
          fs.writeFileSync(path.join(cacheDir, `${code}.png`), buf);
          memEmojiCache.set(code, buf);
          return buf;
        }
      } catch {
        if (signal?.aborted) throwIfAborted(signal);
      }
    }
    memEmojiCache.set(code, null);
  }
  return undefined;
}

function buildStyleAtOffsets(textLen: number, entities: QuoteEntity[]): StyleMask[] {
  const styles: StyleMask[] = Array.from({ length: textLen }, () => ({
    bold: false,
    italic: false,
    underline: false,
    strikethrough: false,
    code: false,
    pre: false,
    blockquote: false,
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
        case "code": s.code = true; break;
        case "pre": s.pre = true; s.code = true; break;
        case "blockquote": s.blockquote = true; break;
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
    a.pre === b.pre &&
    a.blockquote === b.blockquote &&
    a.link === b.link &&
    a.spoiler === b.spoiler &&
    a.customEmojiId === b.customEmojiId
  );
}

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

    const lineHeadStyle = styles[lineStartOffset];
    const lineIsPre = Boolean(lineHeadStyle?.pre);
    const lineIsBlockquote = Boolean(lineHeadStyle?.blockquote);

    if (!rawLine) {
      result.push({ segments: [], width: 0, isPre: lineIsPre, isBlockquote: lineIsBlockquote });
      continue;
    }

    const effectiveMaxWidth = lineIsPre || lineIsBlockquote ? Math.max(80, maxWidth - 16) : maxWidth;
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
        bold: false, italic: false, underline: false, strikethrough: false,
        code: false, pre: false, blockquote: false, link: false, spoiler: false,
      };
      localOffset += g.length;

      if (style.customEmojiId) {
        flushWord();
        const prev = units[units.length - 1];
        if (prev?.kind === "custom_emoji" && prev.customEmojiId === style.customEmojiId) continue;
        units.push({ kind: "custom_emoji", text: g, style, width: fontSize * 1.18, customEmojiId: style.customEmojiId });
        continue;
      }

      if (isEmojiGrapheme(g)) {
        flushWord();
        units.push({ kind: "emoji", text: g, style, width: fontSize * 1.12 });
        continue;
      }

      const w = charWidth(g, fontSize, style.bold, style.code);
      if (CJK_OR_FULLWIDTH_RE.test(g) || g === " " || g === "\t") {
        flushWord();
        units.push({ kind: "text", text: g === "\t" ? "  " : g, style, width: w });
        continue;
      }

      if (wordStyle && sameStyle(wordStyle, style) && wordWidth + w <= effectiveMaxWidth) {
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
      result.push({
        segments: currentSegments,
        width: Math.max(0, currentWidth),
        isPre: lineIsPre,
        isBlockquote: lineIsBlockquote,
      });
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
      if (unit.kind === "text" && unit.text === " " && currentSegments.length === 0) continue;
      if (currentWidth > 0 && currentWidth + unit.width > effectiveMaxWidth) {
        if (unit.kind === "text" && LINE_START_FORBIDDEN_RE.test(unit.text) && currentWidth + unit.width <= effectiveMaxWidth + fontSize * 0.45) {
          appendSegment({ kind: "text", text: unit.text, style: unit.style, width: unit.width });
          pushLine();
          continue;
        }
        pushLine();
        if (unit.kind === "text" && unit.text === " ") continue;
      }
      if (unit.kind === "text" && unit.width > effectiveMaxWidth) {
        for (const ch of splitGraphemes(unit.text)) {
          const cw = charWidth(ch, fontSize, unit.style.bold, unit.style.code);
          if (currentWidth > 0 && currentWidth + cw > effectiveMaxWidth) pushLine();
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
    } catch {}
  }

  const label = splitGraphemes((sender.firstName || sender.name || "?").trim())[0]?.toUpperCase() || "?";
  const bg = senderColor(sender, theme);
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
  isVideo: boolean,
  durationSec?: number
): Promise<{ png: Buffer; width: number; height: number } | undefined> {
  try {
    const resized = await sharp(media, { animated: false })
      .resize(maxW, maxH, { fit: "inside", withoutEnlargement: true })
      .png()
      .toBuffer({ resolveWithObject: true });

    const { width, height } = resized.info;
    const radius = 12;
    const overlays: sharp.OverlayOptions[] = [];

    if (isVideo && width >= 64 && height >= 64) {
      const cx = width / 2;
      const cy = height / 2;
      const r = Math.min(26, Math.max(16, Math.round(Math.min(width, height) * 0.16)));
      const tri = `${(cx - r * 0.3).toFixed(1)},${(cy - r * 0.45).toFixed(1)} ${(cx + r * 0.52).toFixed(1)},${cy.toFixed(1)} ${(cx - r * 0.3).toFixed(1)},${(cy + r * 0.45).toFixed(1)}`;
      let badgeSvg =
        `<circle cx="${cx}" cy="${cy}" r="${r}" fill="rgba(0,0,0,0.52)"/>` +
        `<polygon points="${tri}" fill="#ffffff"/>`;
      if (durationSec !== undefined && durationSec > 0) {
        const dur = formatDuration(durationSec);
        const bw = Math.max(38, dur.length * 8 + 14);
        badgeSvg +=
          `<rect x="8" y="8" width="${bw}" height="20" rx="10" fill="rgba(0,0,0,0.55)"/>` +
          `<text x="${8 + bw / 2}" y="22" text-anchor="middle" font-family="${FONT_SANS}" font-size="12" font-weight="600" fill="#ffffff">${escapeXml(dur)}</text>`;
      }
      overlays.push({
        input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${badgeSvg}</svg>`),
      });
    }

    const roundMask = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect x="0" y="0" width="${width}" height="${height}" rx="${radius}" ry="${radius}" fill="#fff"/></svg>`
    );
    const withBadge = overlays.length > 0 ? await sharp(resized.data).composite(overlays).png().toBuffer() : resized.data;
    const rounded = await sharp(withBadge).composite([{ input: roundMask, blend: "dest-in" }]).png().toBuffer();
    return { png: rounded, width, height };
  } catch {
    return undefined;
  }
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

/** Draw a Telegram-style speech bubble with optional rounded tail at bottom-left. */
function renderBubblePath(x: number, y: number, w: number, h: number, topLeftR: number, bottomLeftTail: boolean): string {
  const r = Math.min(18, Math.floor(w / 2), Math.floor(h / 2));
  const tl = Math.min(topLeftR, r);
  const bl = Math.min(7, r);

  if (!bottomLeftTail) {
    return [
      `M ${x + tl} ${y}`,
      `H ${x + w - r}`,
      `Q ${x + w} ${y} ${x + w} ${y + r}`,
      `V ${y + h - r}`,
      `Q ${x + w} ${y + h} ${x + w - r} ${y + h}`,
      `H ${x + bl}`,
      `Q ${x} ${y + h} ${x} ${y + h - bl}`,
      `V ${y + tl}`,
      `Q ${x} ${y} ${x + tl} ${y}`,
      "Z",
    ].join(" ");
  }

  // Telegram-style subtle outward bottom-left tail curving into the bubble's flat bottom edge.
  return [
    `M ${x + tl} ${y}`,
    `H ${x + w - r}`,
    `Q ${x + w} ${y} ${x + w} ${y + r}`,
    `V ${y + h - r}`,
    `Q ${x + w} ${y + h} ${x + w - r} ${y + h}`,
    `H ${x - 7}`,
    `C ${x - 2} ${y + h} ${x} ${y + h - 5} ${x} ${y + h - 13}`,
    `V ${y + tl}`,
    `Q ${x} ${y} ${x + tl} ${y}`,
    "Z",
  ].join(" ");
}

/** Render one or more Telegram messages into a transparent WebP sticker locally via sharp + SVG. */
export async function renderQuoteSticker(
  messages: QuoteMessageInput[],
  options?: RenderQuoteOptions
): Promise<Buffer> {
  const theme: QuoteTheme = options?.theme === "light" ? "light" : options?.theme === "purple" ? "purple" : "dark";
  const palette = PALETTES[theme];
  const cacheDir = options?.emojiCacheDir ?? path.join(process.cwd(), "assets", "yvlu", "emoji");
  const signal = options?.signal;

  throwIfAborted(signal);
  if (messages.length === 0) throw new Error("没有可渲染的消息");

  // Single standalone sticker mode: small header bubble + crisp sticker below.
  if (messages.length === 1 && messages[0].isStandaloneSticker && messages[0].media) {
    const single = messages[0];
    const headerOnly: QuoteMessageInput = {
      ...single,
      media: undefined,
      isStandaloneSticker: false,
      isVideoMedia: false,
      text: "",
      timestampText: undefined,
    };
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

    const pipeline = sharp(combined).resize(STICKER_MAX_WIDTH, STICKER_MAX_WIDTH, { fit: "inside", withoutEnlargement: true });
    const lossless = await pipeline.clone().webp({ lossless: true, effort: 4 }).toBuffer();
    return lossless.length <= 480 * 1024 ? lossless : pipeline.webp({ quality: 92, alphaQuality: 95 }).toBuffer();
  }

  interface ReactionLayout {
    reaction: QuoteReaction;
    width: number;
    x: number;
    y: number;
  }

  interface PreparedBlock {
    msg: QuoteMessageInput;
    isFirstInGroup: boolean;
    isLastInGroup: boolean;
    avatarPng?: Buffer;
    mediaObj?: { png: Buffer; width: number; height: number };
    nameText: string;
    nameWidth: number;
    viaBotText?: string;
    viaBotWidth: number;
    forwardedText?: string;
    forwardedWidth: number;
    hasVerified: boolean;
    hasStatusBadge: boolean;
    statusEmojiId?: string;
    hasPremiumStar: boolean;
    tagText?: string;
    tagPillWidth: number;
    replyName?: string;
    replyTextLines: MeasuredLine[];
    bodyLines: MeasuredLine[];
    timeWidth: number;
    inlineTime: boolean;
    reactionRows: ReactionLayout[][];
    reactionsHeight: number;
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
    const isFirstInGroup = m.showAvatar;
    const isLastInGroup = i + 1 === messages.length || messages[i + 1].showAvatar;
    const gap = i === 0 ? 0 : isFirstInGroup ? 10 : 4;
    cursorY += gap;

    const avatarPng = isLastInGroup ? await prepareAvatar(m.sender.avatar, m.sender, theme) : undefined;
    const mediaObj = m.media
      ? await prepareMedia(m.media, MAX_CONTENT_WIDTH, 260, Boolean(m.isVideoMedia), m.mediaDurationSec)
      : undefined;

    const rawName = isFirstInGroup
      ? m.sender.name || [m.sender.firstName, m.sender.lastName].filter(Boolean).join(" ") || "Unknown"
      : "";
    const hasVerified = Boolean(isFirstInGroup && m.sender.isVerified);
    const statusEmojiId = isFirstInGroup ? m.sender.statusEmojiId : undefined;
    const hasStatusIcon = Boolean(statusEmojiId && options?.customEmojis?.has(statusEmojiId));
    const hasPremiumStar = Boolean(isFirstInGroup && !hasStatusIcon && m.sender.isPremium);
    const hasStatusBadge = hasStatusIcon || hasPremiumStar;
    const badgeWidth = (hasVerified ? STATUS_ICON_SIZE + 5 : 0) + (hasStatusBadge ? STATUS_ICON_SIZE + 5 : 0);

    const viaBotText = isFirstInGroup && m.viaBot ? `via @${m.viaBot.replace(/^@/, "")}` : undefined;
    const viaBotWidth = viaBotText ? measureString(viaBotText, META_FONT_SIZE, false, false) + 6 : 0;

    const tagText = isFirstInGroup ? m.sender.senderTag : undefined;
    const tagPillWidth = tagText ? Math.ceil(measureString(tagText, TAG_FONT_SIZE, false, false) + TAG_PAD_X * 2) : 0;

    const maxNameBudget = MAX_CONTENT_WIDTH - badgeWidth - viaBotWidth - (tagPillWidth ? 12 + tagPillWidth : 0);
    const truncatedName = rawName ? truncateToWidth(rawName, Math.max(48, maxNameBudget), NAME_FONT_SIZE, true) : { text: "", width: 0 };

    const forwardedText = m.forwardedFrom ? `转发自 ${m.forwardedFrom}` : undefined;
    const forwardedTruncated = forwardedText
      ? truncateToWidth(forwardedText, MAX_CONTENT_WIDTH, META_FONT_SIZE, false)
      : { text: undefined, width: 0 };

    let replyName: string | undefined;
    let replyTextLines: MeasuredLine[] = [];
    if (m.reply && (m.reply.text || m.reply.name)) {
      replyName = truncateToWidth(m.reply.name || "Unknown", MAX_CONTENT_WIDTH - 20, 15, true).text;
      const wrappedReply = layoutTextLines(m.reply.text || "", m.reply.entities ?? [], REPLY_FONT_SIZE, MAX_CONTENT_WIDTH - 16);
      replyTextLines = wrappedReply.slice(0, 1);
      if (wrappedReply.length > 1 && replyTextLines[0]) {
        replyTextLines[0].segments.push({
          kind: "text",
          text: "…",
          style: { bold: false, italic: false, underline: false, strikethrough: false, code: false, pre: false, blockquote: false, link: false, spoiler: false },
          width: REPLY_FONT_SIZE * 0.8,
        });
        replyTextLines[0].width += REPLY_FONT_SIZE * 0.8;
      }
    }

    const bodyLines = layoutTextLines(m.text, m.entities ?? [], BODY_FONT_SIZE, MAX_CONTENT_WIDTH);
    collectEmojis(bodyLines);
    collectEmojis(replyTextLines);

    const reactions = (m.reactions ?? []).filter((r) => r.count > 0).slice(0, 6);
    for (const r of reactions) {
      if (r.emoji) emojiNeeded.add(r.emoji);
    }

    const timeWidth = m.timestampText ? Math.ceil(measureString(m.timestampText, TIME_FONT_SIZE, false, false)) : 0;
    const lastBodyLine = bodyLines[bodyLines.length - 1];
    const hasSpecialLastLine = Boolean(lastBodyLine?.isPre || lastBodyLine?.isBlockquote);
    const inlineTime = Boolean(
      m.timestampText &&
      reactions.length === 0 &&
      lastBodyLine &&
      lastBodyLine.segments.length > 0 &&
      !hasSpecialLastLine &&
      lastBodyLine.width + timeWidth + 12 <= MAX_CONTENT_WIDTH
    );

    const headerWidth = isFirstInGroup
      ? truncatedName.width + badgeWidth + viaBotWidth + (tagPillWidth ? 12 + tagPillWidth : 0)
      : 0;
    const replyWidth = replyName
      ? Math.max(measureString(replyName, 15, true, false), replyTextLines[0]?.width ?? 0) + 20
      : 0;
    const bodyMaxWidth = bodyLines.reduce((max, l, idx) => {
      const extra = l.isPre || l.isBlockquote ? 16 : 0;
      const tExtra = inlineTime && idx === bodyLines.length - 1 ? timeWidth + 12 : 0;
      return Math.max(max, l.width + extra + tExtra);
    }, 0);
    const mediaW = mediaObj?.width ?? 0;

    // Measure reactions width to help decide bubble width before wrapping rows.
    const reactionWidths = reactions.map((r) => {
      const countW = measureString(String(r.count), REACTION_FONT_SIZE, true, false);
      return Math.ceil(10 + REACTION_ICON_SIZE + 5 + countW + 10);
    });
    const reactionsSingleRowW = reactionWidths.length
      ? reactionWidths.reduce((s, w) => s + w, 0) + (reactionWidths.length - 1) * 6 + (!inlineTime && timeWidth ? timeWidth + 12 : 0)
      : 0;

    const minTimeWidth = !inlineTime && timeWidth && reactions.length === 0 && !mediaObj ? timeWidth + 8 : 0;
    const contentWidth = Math.min(
      MAX_CONTENT_WIDTH,
      Math.max(headerWidth, forwardedTruncated.width, replyWidth, bodyMaxWidth, mediaW, Math.min(MAX_CONTENT_WIDTH, reactionsSingleRowW), minTimeWidth, 108)
    );
    const bubbleWidth = Math.max(140, Math.ceil(contentWidth + PAD_X * 2));
    const innerContentW = bubbleWidth - PAD_X * 2;

    // Layout reaction pills across rows within innerContentW.
    const reactionRows: ReactionLayout[][] = [];
    if (reactions.length > 0) {
      let row: ReactionLayout[] = [];
      let rx = 0;
      let ry = 0;
      for (let ri = 0; ri < reactions.length; ri++) {
        const pw = reactionWidths[ri];
        if (row.length > 0 && rx + pw > innerContentW) {
          reactionRows.push(row);
          row = [];
          rx = 0;
          ry += REACTION_PILL_HEIGHT + 6;
        }
        row.push({ reaction: reactions[ri], width: pw, x: rx, y: ry });
        rx += pw + 6;
      }
      if (row.length > 0) reactionRows.push(row);
    }
    const lastReactionRow = reactionRows[reactionRows.length - 1];
    const timeFitsReactionRow = Boolean(
      !inlineTime &&
      m.timestampText &&
      lastReactionRow &&
      lastReactionRow.length > 0 &&
      lastReactionRow[lastReactionRow.length - 1].x + lastReactionRow[lastReactionRow.length - 1].width + 10 + timeWidth <= innerContentW
    );
    const reactionsHeight = reactionRows.length > 0
      ? reactionRows.length * REACTION_PILL_HEIGHT + (reactionRows.length - 1) * 6
      : 0;

    let bubbleHeight = PAD_Y * 2;
    if (isFirstInGroup) bubbleHeight += Math.max(NAME_FONT_SIZE + 4, TAG_PILL_HEIGHT) + 5;
    if (forwardedTruncated.text) bubbleHeight += META_FONT_SIZE + 6;
    if (replyName) bubbleHeight += 48 + (mediaObj || bodyLines.length || reactionsHeight ? 7 : 0);
    if (mediaObj) bubbleHeight += mediaObj.height + (bodyLines.length || reactionsHeight ? 7 : 0);
    if (bodyLines.length > 0) {
      for (const line of bodyLines) {
        bubbleHeight += line.segments.length === 0 ? BLANK_LINE_HEIGHT : BODY_LINE_HEIGHT;
      }
    }
    if (!isFirstInGroup && !forwardedTruncated.text && !replyName && !mediaObj && bodyLines.length === 0) {
      bubbleHeight += BODY_LINE_HEIGHT;
    }
    if (reactionsHeight > 0) bubbleHeight += (bodyLines.length > 0 ? 6 : 0) + reactionsHeight;
    if (m.timestampText && !inlineTime && !timeFitsReactionRow && !(mediaObj && bodyLines.length === 0 && reactionsHeight === 0)) {
      bubbleHeight += 18;
    }
    if (isLastInGroup) {
      bubbleHeight = Math.max(bubbleHeight, AVATAR_SIZE);
    }

    blocks.push({
      msg: m,
      isFirstInGroup,
      isLastInGroup,
      avatarPng,
      mediaObj,
      nameText: truncatedName.text,
      nameWidth: truncatedName.width,
      viaBotText,
      viaBotWidth,
      forwardedText: forwardedTruncated.text,
      forwardedWidth: forwardedTruncated.width,
      hasVerified,
      hasStatusBadge,
      statusEmojiId: hasStatusIcon ? statusEmojiId : undefined,
      hasPremiumStar,
      tagText,
      tagPillWidth,
      replyName,
      replyTextLines,
      bodyLines,
      timeWidth,
      inlineTime,
      reactionRows,
      reactionsHeight,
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
    resizedCache.set(`e:${emoji}:${REACTION_ICON_SIZE}`, {
      buf: await sharp(buf).resize(REACTION_ICON_SIZE, REACTION_ICON_SIZE).png().toBuffer(),
      w: REACTION_ICON_SIZE,
      h: REACTION_ICON_SIZE,
    });
  }
  if (options?.customEmojis) {
    for (const [id, buf] of options.customEmojis.entries()) {
      for (const size of [emojiSize, STATUS_ICON_SIZE, REACTION_ICON_SIZE]) {
        try {
          resizedCache.set(`c:${id}:${size}`, {
            buf: await sharp(buf, { animated: false }).resize(size, size).png().toBuffer(),
            w: size,
            h: size,
          });
        } catch {}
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
    defaultFill: string,
    blockWidth: number,
    accentColor: string
  ) => {
    // Draw contiguous pre / blockquote block backgrounds first.
    const yPositions: number[] = [];
    let cy = startY;
    for (const l of lines) {
      yPositions.push(cy);
      cy += l.segments.length === 0 ? BLANK_LINE_HEIGHT : lineHeight;
    }

    let i = 0;
    while (i < lines.length) {
      const l = lines[i];
      if (!l.isPre && !l.isBlockquote) {
        i++;
        continue;
      }
      const isPre = l.isPre;
      let j = i;
      while (j + 1 < lines.length && (isPre ? lines[j + 1].isPre : lines[j + 1].isBlockquote && !lines[j + 1].isPre)) {
        j++;
      }
      const top = yPositions[i] - 2;
      const lastH = lines[j].segments.length === 0 ? BLANK_LINE_HEIGHT : lineHeight;
      const height = yPositions[j] + lastH - top + 2;
      if (isPre) {
        svgParts.push(
          `<rect x="${startX}" y="${top}" width="${blockWidth}" height="${height}" rx="8" fill="${palette.codeBlockBg}"/>` +
          `<rect x="${startX}" y="${top}" width="3" height="${height}" rx="1.5" fill="${accentColor}"/>`
        );
      } else {
        svgParts.push(
          `<rect x="${startX}" y="${top}" width="${blockWidth}" height="${height}" rx="6" fill="${palette.blockquoteBg}"/>` +
          `<rect x="${startX}" y="${top}" width="3" height="${height}" rx="1.5" fill="${accentColor}"/>`
        );
      }
      i = j + 1;
    }

    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      if (line.segments.length === 0) continue;
      let x = startX + (line.isPre || line.isBlockquote ? 10 : 0);
      const baselineY = yPositions[li] + fontSize;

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

        if (seg.style.code && !seg.style.pre) {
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
      // Align avatar to bottom-left of the sender's last bubble in a contiguous group.
      const avatarTop = by + Math.max(0, b.bubbleHeight - AVATAR_SIZE);
      pushComposite(b.avatarPng, 0, avatarTop, AVATAR_SIZE, AVATAR_SIZE);
    }

    svgParts.push(
      `<path d="${renderBubblePath(bx, by, b.bubbleWidth, b.bubbleHeight, b.isFirstInGroup ? 18 : 7, b.isLastInGroup)}" fill="${palette.bubbleBg}"/>`
    );

    let y = by + PAD_Y;
    const innerX = bx + PAD_X;
    const innerW = b.bubbleWidth - PAD_X * 2;
    const nameColor = senderColor(b.msg.sender, theme);

    if (b.isFirstInGroup) {
      const rowHeight = Math.max(NAME_FONT_SIZE + 4, TAG_PILL_HEIGHT);
      const nameBaselineY = y + Math.round((rowHeight + NAME_FONT_SIZE) / 2) - 2;
      const badgeTopY = y + Math.round((rowHeight - STATUS_ICON_SIZE) / 2);

      const maxNameEnd = b.tagText ? bx + b.bubbleWidth - PAD_X - b.tagPillWidth - 10 : bx + b.bubbleWidth - PAD_X;
      svgParts.push(
        `<text x="${innerX}" y="${nameBaselineY}" font-family="${FONT_SANS}" font-size="${NAME_FONT_SIZE}" font-weight="700" fill="${nameColor}">${escapeXml(b.nameText)}</text>`
      );

      let badgeX = Math.min(innerX + b.nameWidth + 5, maxNameEnd);
      if (b.hasVerified && badgeX + STATUS_ICON_SIZE <= maxNameEnd) {
        svgParts.push(renderVerifiedSvg(badgeX, badgeTopY, STATUS_ICON_SIZE));
        badgeX += STATUS_ICON_SIZE + 5;
      }
      if (b.statusEmojiId && badgeX + STATUS_ICON_SIZE <= maxNameEnd) {
        const statusIcon = resizedCache.get(`c:${b.statusEmojiId}:${STATUS_ICON_SIZE}`);
        if (statusIcon) {
          pushComposite(statusIcon.buf, badgeX, badgeTopY, statusIcon.w, statusIcon.h);
          badgeX += STATUS_ICON_SIZE + 5;
        }
      } else if (b.hasPremiumStar && badgeX + STATUS_ICON_SIZE <= maxNameEnd) {
        svgParts.push(renderPremiumStarSvg(badgeX, badgeTopY, STATUS_ICON_SIZE, "tgPremiumGrad"));
        badgeX += STATUS_ICON_SIZE + 5;
      }
      if (b.viaBotText && badgeX + b.viaBotWidth <= maxNameEnd) {
        svgParts.push(
          `<text x="${badgeX}" y="${nameBaselineY}" font-family="${FONT_SANS}" font-size="${META_FONT_SIZE}" font-weight="500" fill="${palette.link}">${escapeXml(b.viaBotText)}</text>`
        );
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
      y += rowHeight + 5;
    }

    if (b.forwardedText) {
      svgParts.push(
        `<text x="${innerX}" y="${y + META_FONT_SIZE}" font-family="${FONT_SANS}" font-size="${META_FONT_SIZE}" font-weight="500" fill="${palette.link}">${escapeXml(b.forwardedText)}</text>`
      );
      y += META_FONT_SIZE + 6;
    }

    if (b.replyName) {
      const replyAccent = b.msg.reply?.accentColorHex || palette.replyAccent;
      const replyW = b.bubbleWidth - PAD_X * 2;
      svgParts.push(
        `<rect x="${innerX}" y="${y}" width="${replyW}" height="46" rx="7" fill="${palette.replyBg}"/>` +
        `<rect x="${innerX}" y="${y}" width="3.5" height="46" rx="1.75" fill="${replyAccent}"/>` +
        `<text x="${innerX + 11}" y="${y + 18}" font-family="${FONT_SANS}" font-size="15" font-weight="700" fill="${replyAccent}">${escapeXml(b.replyName)}</text>`
      );
      renderLines(b.replyTextLines, innerX + 11, y + 21, REPLY_FONT_SIZE, REPLY_LINE_HEIGHT, palette.text, replyW - 14, replyAccent);
      y += 48 + (b.mediaObj || b.bodyLines.length || b.reactionsHeight ? 7 : 0);
    }

    if (b.mediaObj) {
      const mediaTop = y;
      pushComposite(b.mediaObj.png, innerX, mediaTop, b.mediaObj.width, b.mediaObj.height);
      if (b.msg.timestampText && b.bodyLines.length === 0 && b.reactionsHeight === 0 && b.mediaObj.width >= b.timeWidth + 24) {
        const pillW = b.timeWidth + 14;
        const pillX = innerX + b.mediaObj.width - pillW - 6;
        const pillY = mediaTop + b.mediaObj.height - 24;
        svgParts.push(
          `<rect x="${pillX}" y="${pillY}" width="${pillW}" height="18" rx="9" fill="rgba(0,0,0,0.55)"/>` +
          `<text x="${pillX + pillW / 2}" y="${pillY + 13}" text-anchor="middle" font-family="${FONT_SANS}" font-size="12" font-weight="500" fill="#ffffff">${escapeXml(b.msg.timestampText)}</text>`
        );
      }
      y += b.mediaObj.height + (b.bodyLines.length || b.reactionsHeight ? 7 : 0);
    }

    if (b.bodyLines.length > 0) {
      renderLines(b.bodyLines, innerX, y, BODY_FONT_SIZE, BODY_LINE_HEIGHT, palette.text, innerW, nameColor);
      for (const l of b.bodyLines) {
        y += l.segments.length === 0 ? BLANK_LINE_HEIGHT : BODY_LINE_HEIGHT;
      }
    }

    if (b.reactionRows.length > 0) {
      if (b.bodyLines.length > 0) y += 6;
      const reactionTop = y;
      for (const row of b.reactionRows) {
        for (const item of row) {
          const rx = innerX + item.x;
          const ry = reactionTop + item.y;
          const bg = item.reaction.chosen ? palette.reactionChosenBg : palette.reactionBg;
          const fg = item.reaction.chosen ? palette.reactionChosenText : palette.reactionText;
          svgParts.push(
            `<rect x="${rx}" y="${ry}" width="${item.width}" height="${REACTION_PILL_HEIGHT}" rx="${REACTION_PILL_HEIGHT / 2}" fill="${bg}"/>`
          );
          const iconX = rx + 9;
          const iconY = ry + Math.round((REACTION_PILL_HEIGHT - REACTION_ICON_SIZE) / 2);
          if (item.reaction.customEmojiId) {
            const custom = resizedCache.get(`c:${item.reaction.customEmojiId}:${REACTION_ICON_SIZE}`);
            if (custom) pushComposite(custom.buf, iconX, iconY, custom.w, custom.h);
          } else if (item.reaction.emoji) {
            const emoji = resizedCache.get(`e:${item.reaction.emoji}:${REACTION_ICON_SIZE}`);
            if (emoji) pushComposite(emoji.buf, iconX, iconY, emoji.w, emoji.h);
            else {
              svgParts.push(
                `<text x="${iconX}" y="${ry + 18}" font-family="${FONT_SANS}" font-size="${REACTION_ICON_SIZE}" fill="${fg}">${escapeXml(item.reaction.emoji)}</text>`
              );
            }
          }
          svgParts.push(
            `<text x="${iconX + REACTION_ICON_SIZE + 5}" y="${ry + 18}" font-family="${FONT_SANS}" font-size="${REACTION_FONT_SIZE}" font-weight="600" fill="${fg}">${item.reaction.count}</text>`
          );
        }
      }
    }

    if (b.msg.timestampText && !(b.mediaObj && b.bodyLines.length === 0 && b.reactionsHeight === 0)) {
      const timeX = bx + b.bubbleWidth - PAD_X;
      const timeY = b.inlineTime
        ? y - BODY_LINE_HEIGHT + BODY_FONT_SIZE + 1
        : by + b.bubbleHeight - PAD_Y + 2;
      svgParts.push(
        `<text x="${timeX}" y="${timeY}" text-anchor="end" font-family="${FONT_SANS}" font-size="${TIME_FONT_SIZE}" font-weight="400" fill="${palette.subText}">${escapeXml(b.msg.timestampText)}</text>`
      );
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
