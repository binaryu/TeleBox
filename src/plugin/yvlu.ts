import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Plugin } from "@utils/pluginBase";
import { getPrefixes } from "@utils/pluginManager";
import { getGlobalClient } from "@utils/runtimeManager";
import { createDirectoryInAssets } from "@utils/pathHelpers";
import { reviveEntities } from "@utils/tlRevive";
import { getCommandSignal } from "@utils/commandTasks";
import { htmlEscape } from "@utils/htmlEscape";
import {
  renderQuoteSticker,
  type QuoteEntity,
  type QuoteMessageInput,
  type QuoteReaction,
  type QuoteReplyBlock,
  type QuoteTheme,
} from "@utils/yvlu/quoteRenderer";
import { Api } from "teleproto";
import sharp from "sharp";

const execFileAsync = promisify(execFile);
const MAX_PICK_POSITION = 100;
const MAX_COUNT = 5;

interface YvluConfig {
  stickerSetShortName: string;
  theme?: QuoteTheme;
  showProgress?: boolean;
  showTime?: boolean;
}

const FALLBACK_PEER_COLORS: Array<{ dark: string; light: string }> = [
  { dark: "#ff8882", light: "#d64541" },
  { dark: "#ffd06b", light: "#c97a16" },
  { dark: "#b694f6", light: "#7b4fe0" },
  { dark: "#7be085", light: "#229a47" },
  { dark: "#6be0dd", light: "#14999b" },
  { dark: "#73b9ff", light: "#1d74d6" },
  { dark: "#f691c7", light: "#c43f8e" },
];

function intToHexColor(colorInt: number): string {
  return `#${(colorInt & 0xffffff).toString(16).padStart(6, "0")}`;
}

function formatMessageTime(dateSec?: number, editDateSec?: number, editHide?: boolean): string | undefined {
  if (!dateSec) return undefined;
  const d = new Date(dateSec * 1000);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const hhmm = `${hh}:${mm}`;
  return editDateSec && !editHide ? `已编辑 ${hhmm}` : hhmm;
}

function hashCode(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  }
  return h;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const reason = signal.reason;
  if (reason instanceof Error) throw reason;
  const err = new Error(typeof reason === "string" && reason ? reason : "Command cancelled");
  err.name = "AbortError";
  throw err;
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (!error || typeof error !== "object") return false;
  const name = (error as { name?: string }).name;
  return name === "AbortError" || name === "CommandInterrupted";
}

function isWebmBuffer(buf: Buffer): boolean {
  return buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
}

function isTgsBuffer(buf: Buffer): boolean {
  return buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

function isMp4Buffer(buf: Buffer): boolean {
  return buf.length >= 8 && buf.subarray(4, 8).toString("ascii") === "ftyp";
}

async function extractVideoFirstFrame(buffer: Buffer, signal?: AbortSignal): Promise<Buffer> {
  throwIfAborted(signal);
  const tmpFile = path.join(os.tmpdir(), `yvlu_frame_${Date.now()}_${Math.random().toString(36).slice(2)}.video`);
  try {
    fs.writeFileSync(tmpFile, buffer);
    const { stdout } = await execFileAsync(
      "ffmpeg",
      ["-i", tmpFile, "-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "pipe:1"],
      { encoding: "buffer", maxBuffer: 32 * 1024 * 1024, timeout: 15000, signal }
    );
    return stdout as Buffer;
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
}

async function extractTgsFirstFrame(buffer: Buffer, signal?: AbortSignal): Promise<Buffer | undefined> {
  throwIfAborted(signal);
  const id = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const tgsPath = path.join(os.tmpdir(), `yvlu_tgs_${id}.tgs`);
  const pngPath = path.join(os.tmpdir(), `yvlu_tgs_${id}.png`);
  // Pick first non-transparent frame so fade-in TGS gifts/emojis don't render blank.
  const py = [
    "import sys",
    "from rlottie_python import LottieAnimation",
    "anim = LottieAnimation.from_tgs(sys.argv[1])",
    "total = max(1, anim.lottie_animation_get_totalframe())",
    "chosen = 0",
    "for cand in (0, total // 4, total // 2, total - 1):",
    "    f = max(0, min(total - 1, cand))",
    "    img = anim.render_pillow_frame(f)",
    "    if img.getextrema()[3][1] > 16:",
    "        chosen = f",
    "        break",
    "anim.save_frame(sys.argv[2], frame_num=chosen)",
  ].join("\n");
  try {
    fs.writeFileSync(tgsPath, buffer);
    await execFileAsync("python3", ["-c", py, tgsPath, pngPath], { timeout: 15000, signal });
    if (fs.existsSync(pngPath)) return fs.readFileSync(pngPath);
    return undefined;
  } catch (err) {
    if (isAbortError(err, signal)) throw err;
    console.warn("[yvlu] TGS 首帧提取失败:", err instanceof Error ? err.message : err);
    return undefined;
  } finally {
    try { fs.unlinkSync(tgsPath); } catch {}
    try { fs.unlinkSync(pngPath); } catch {}
  }
}

async function normalizeImageFrame(buffer: Buffer, signal?: AbortSignal): Promise<Buffer | undefined> {
  throwIfAborted(signal);
  if (!buffer.length) return undefined;
  if (isTgsBuffer(buffer)) return extractTgsFirstFrame(buffer, signal);
  if (isWebmBuffer(buffer) || isMp4Buffer(buffer)) {
    try {
      return await extractVideoFirstFrame(buffer, signal);
    } catch (err) {
      if (isAbortError(err, signal)) throw err;
      return undefined;
    }
  }
  try {
    return await sharp(buffer, { animated: false }).png().toBuffer();
  } catch {
    return undefined;
  }
}

async function extractMessageMediaFrame(
  message: Api.Message,
  signal?: AbortSignal
): Promise<{ buffer?: Buffer; isSticker: boolean; isVideo: boolean; durationSec?: number }> {
  throwIfAborted(signal);
  if (!message.media) return { isSticker: false, isVideo: false };

  const doc = message.media instanceof Api.MessageMediaDocument ? (message.media.document as Api.Document | undefined) : undefined;
  const isSticker = Boolean(doc?.attributes?.some((a) => a instanceof Api.DocumentAttributeSticker));
  const videoAttr = doc?.attributes?.find((a): a is Api.DocumentAttributeVideo => a instanceof Api.DocumentAttributeVideo);
  const mime = (doc?.mimeType || "").toLowerCase();
  const isPhoto = message.media instanceof Api.MessageMediaPhoto;
  const isVideoOrGif = !isSticker && (mime.startsWith("video/") || mime === "image/gif" || Boolean(videoAttr));
  const isImageDoc = mime.startsWith("image/");

  if (!isPhoto && !isSticker && !isVideoOrGif && !isImageDoc) {
    return { isSticker: false, isVideo: false };
  }

  const attempts: Array<{ thumb?: number }> = isSticker && (mime === "application/x-tgsticker" || mime === "video/webm")
    ? [{ thumb: 1 }, {}]
    : isVideoOrGif
      ? [{ thumb: 1 }, {}]
      : [{}, { thumb: 1 }];

  for (const opts of attempts) {
    throwIfAborted(signal);
    try {
      const data = await message.downloadMedia(opts);
      if (!Buffer.isBuffer(data) || !data.length) continue;
      const frame = await normalizeImageFrame(data, signal);
      if (frame) {
        return {
          buffer: frame,
          isSticker,
          isVideo: isVideoOrGif,
          durationSec: videoAttr?.duration,
        };
      }
    } catch (err) {
      if (isAbortError(err, signal)) throw err;
    }
  }
  return { isSticker, isVideo: isVideoOrGif, durationSec: videoAttr?.duration };
}

function convertEntities(entities: Api.TypeMessageEntity[] | undefined): QuoteEntity[] {
  if (!entities?.length) return [];
  const mapped: QuoteEntity[] = [];
  for (const entity of entities) {
    const base = { offset: entity.offset, length: entity.length };
    if (entity instanceof Api.MessageEntityBold) mapped.push({ ...base, type: "bold" });
    else if (entity instanceof Api.MessageEntityItalic) mapped.push({ ...base, type: "italic" });
    else if (entity instanceof Api.MessageEntityUnderline) mapped.push({ ...base, type: "underline" });
    else if (entity instanceof Api.MessageEntityStrike) mapped.push({ ...base, type: "strikethrough" });
    else if (entity instanceof Api.MessageEntityCode) mapped.push({ ...base, type: "code" });
    else if (entity instanceof Api.MessageEntityPre) mapped.push({ ...base, type: "pre" });
    else if (entity instanceof Api.MessageEntityBlockquote) mapped.push({ ...base, type: "blockquote" });
    else if (entity instanceof Api.MessageEntityTextUrl) mapped.push({ ...base, type: "text_url" });
    else if (entity instanceof Api.MessageEntityUrl) mapped.push({ ...base, type: "url" });
    else if (entity instanceof Api.MessageEntityMention || entity instanceof Api.MessageEntityMentionName) {
      mapped.push({ ...base, type: "mention" });
    } else if (entity instanceof Api.MessageEntityHashtag) mapped.push({ ...base, type: "hashtag" });
    else if (entity instanceof Api.MessageEntityCashtag) mapped.push({ ...base, type: "cashtag" });
    else if (entity instanceof Api.MessageEntityBotCommand) mapped.push({ ...base, type: "bot_command" });
    else if (entity instanceof Api.MessageEntityEmail) mapped.push({ ...base, type: "email" });
    else if (entity instanceof Api.MessageEntityPhone) mapped.push({ ...base, type: "phone_number" });
    else if (entity instanceof Api.MessageEntitySpoiler) mapped.push({ ...base, type: "spoiler" });
    else if (entity instanceof Api.MessageEntityCustomEmoji) {
      mapped.push({ ...base, type: "custom_emoji", customEmojiId: entity.documentId.toString() });
    }
  }
  return mapped;
}

function getPeerNumericId(peer?: Api.TypePeer): number | undefined {
  if (!peer) return undefined;
  if (peer instanceof Api.PeerUser) return Number(peer.userId);
  if (peer instanceof Api.PeerChat) return -Number(peer.chatId);
  if (peer instanceof Api.PeerChannel) return -Number(peer.channelId);
  return undefined;
}

function entityDisplayName(entity: any): string {
  const first = entity?.firstName || entity?.title || "";
  const last = entity?.lastName || "";
  const joined = [first, last].filter(Boolean).join(" ").trim();
  return joined || entity?.name || entity?.username || "未知来源";
}

async function resolveForwardSender(forwardHeader: Api.MessageFwdHeader, client: NonNullable<Api.Message["client"]>) {
  const fallbackName = forwardHeader.fromName || forwardHeader.savedFromName || forwardHeader.postAuthor || "未知来源";
  const peers = [forwardHeader.fromId, forwardHeader.savedFromPeer, forwardHeader.savedFromId].filter(Boolean);
  for (const peer of peers) {
    try {
      const entity = await client.getEntity(peer as any);
      if (entity) return entity;
    } catch {
      // Ignore private channels or unreachable peers and fall back cleanly.
    }
  }
  return {
    id: getPeerNumericId(forwardHeader.fromId || forwardHeader.savedFromId || forwardHeader.savedFromPeer) || hashCode(fallbackName),
    firstName: fallbackName,
    lastName: "",
    name: fallbackName,
  };
}

async function getGroupSenderTag(
  client: NonNullable<Api.Message["client"]>,
  message: Api.Message
): Promise<{ tag: string; role: "owner" | "admin" | "member" } | undefined> {
  if (message.fwdFrom || !(message.fromId instanceof Api.PeerUser)) return undefined;
  try {
    let participant: any;
    if (message.peerId instanceof Api.PeerChannel) {
      const inputPeer = await client.getInputEntity(message.peerId);
      if (!(inputPeer instanceof Api.InputPeerChannel)) return undefined;
      const result = await client.invoke(
        new Api.channels.GetParticipant({
          channel: new Api.InputChannel({ channelId: inputPeer.channelId, accessHash: inputPeer.accessHash }),
          participant: await client.getInputEntity(message.fromId),
        })
      );
      participant = result.participant;
    } else if (message.peerId instanceof Api.PeerChat) {
      const result = await client.invoke(new Api.messages.GetFullChat({ chatId: message.peerId.chatId }));
      const uid = message.fromId.userId.toString();
      participant = (result.fullChat as Api.ChatFull)?.participants instanceof Api.ChatParticipants
        ? ((result.fullChat as Api.ChatFull).participants as Api.ChatParticipants).participants.find(
            (p) => p.userId?.toString() === uid
          )
        : undefined;
    } else {
      return undefined;
    }

    if (participant instanceof Api.ChannelParticipantCreator || participant instanceof Api.ChatParticipantCreator) {
      return { tag: participant.rank?.trim() || "群主", role: "owner" };
    }
    if (participant instanceof Api.ChannelParticipantAdmin || participant instanceof Api.ChatParticipantAdmin) {
      return { tag: participant.rank?.trim() || "管理员", role: "admin" };
    }
    const memberTag = participant?.rank?.trim();
    return memberTag ? { tag: memberTag, role: "member" } : undefined;
  } catch {
    return undefined;
  }
}

function parsePickPositions(value: string): number[] {
  if (!/^\d+(?:[,，]\d+)*$/.test(value)) {
    throw new Error("用法：pick 1,6,8（序号之间用逗号，不加空格）");
  }
  const positions = [...new Set(value.split(/[,，]/).map(Number))].sort((a, b) => a - b);
  if (positions.some((n) => !Number.isSafeInteger(n) || n < 1 || n > MAX_PICK_POSITION)) {
    throw new Error("消息序号必须是 1–100 的整数");
  }
  if (positions.length > MAX_COUNT) {
    throw new Error(`最多选择 ${MAX_COUNT} 条消息`);
  }
  return positions;
}

function selectPickedMessages<T>(messages: T[], positions: number[]): T[] {
  const missing = positions.filter((n) => n > messages.length);
  if (missing.length) {
    throw new Error(`未找到第 ${missing.join("、")} 条消息；当前范围内只有 ${messages.length} 条`);
  }
  return positions.map((n) => messages[n - 1]);
}

function parseQuoteOverride(value: string, label: string): string {
  const raw = value.trim();
  const trimmed =
    (raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))
      ? raw.slice(1, -1).trim()
      : raw;
  if (!trimmed || trimmed.length > 64 || /[\r\n]/.test(trimmed)) {
    throw new Error(`${label}必须为 1–64 个字符，且不能换行`);
  }
  return trimmed;
}

function parseOverrideAndText(value: string, label: string): { override: string; text?: string } {
  const match = value.trim().match(/^(?:"([^"]+)"|'([^']+)'|(\S+))(?:\s+([\s\S]+))?$/);
  if (!match) throw new Error(`请提供${label}`);
  return {
    override: parseQuoteOverride(match[1] || match[2] || match[3], label),
    text: match[4]?.trim() || undefined,
  };
}

function getWebpSize(buf: Buffer): { width: number; height: number } {
  if (buf.length >= 30 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
    const chunk = buf.toString("ascii", 12, 16);
    if (chunk === "VP8 ") return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    if (chunk === "VP8L") {
      const data = buf.readUInt32LE(21);
      return { width: (data & 0x3fff) + 1, height: ((data >> 14) & 0x3fff) + 1 };
    }
    if (chunk === "VP8X") {
      return {
        width: (buf.readUInt32LE(24) & 0xffffff) + 1,
        height: (buf.readUInt32LE(27) & 0xffffff) + 1,
      };
    }
  }
  return { width: 512, height: 512 };
}

const mainPrefix = getPrefixes()[0] || ".";
const helpText = [
  "<b>🎨 YVLU 纯本地语录贴纸生成器</b>",
  "",
  "<b>1. 生成语录（需回复一条消息）</b>",
  `• <code>${mainPrefix}y [数量]</code> - 生成连续 1–5 条消息语录`,
  `• <code>${mainPrefix}y pick 1,6,8</code> - 从回复消息起向后跳选（1–100 内最多 5 条）`,
  `• <code>${mainPrefix}y r [数量]</code> - 连同被回复的引用内容一并渲染`,
  `• <code>${mainPrefix}y &lt;自定义文字&gt;</code> - 覆盖首条消息文本`,
  `• <code>${mainPrefix}y name 名字 [文字]</code> - 自定义首条发送者名字`,
  `• <code>${mainPrefix}y tag 标签 [文字]</code> - 自定义首条群标签`,
  `• <code>${mainPrefix}y as 名字 | 标签 [文字]</code> - 同时自定义名字、标签与文字`,
  "",
  "<b>2. 贴纸包与外观</b>",
  `• <code>${mainPrefix}y s</code> - 回复贴纸或图片，添加到个人贴纸包`,
  `• <code>${mainPrefix}y config sticker &lt;简称&gt;</code> - 设置贴纸包 ShortName`,
  `• <code>${mainPrefix}y theme dark|purple|light</code> - 切换暗夜蓝/暗紫/浅色主题`,
  `• <code>${mainPrefix}y time on|off</code> - 切换右下角消息时间戳`,
  `• <code>${mainPrefix}y progress on|off</code> - 切换生成中提示`,
  `• <code>${mainPrefix}y config</code> - 查看当前配置`,
].join("\n");

class YvluPlugin extends Plugin {
  description = helpText;
  commandTasks = { y: { timeoutMs: 60_000 } };

  private config: YvluConfig = { stickerSetShortName: "", theme: "dark", showProgress: false, showTime: true };
  private configPath = "";
  private readonly customEmojiCache = new Map<string, Buffer>();
  private readonly peerColorMap = new Map<number, { dark: string; light: string }>();
  private peerColorsLoaded = false;
  private readonly botUsernameCache = new Map<string, string | undefined>();

  private loadConfig(): void {
    try {
      if (!this.configPath) {
        this.configPath = path.join(createDirectoryInAssets("yvlu"), "config.json");
      }
      if (!fs.existsSync(this.configPath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.configPath, "utf8")) as Partial<YvluConfig>;
      const theme: QuoteTheme = parsed.theme === "light" ? "light" : parsed.theme === "purple" ? "purple" : "dark";
      this.config = {
        stickerSetShortName: parsed.stickerSetShortName || "",
        theme,
        showProgress: Boolean(parsed.showProgress),
        showTime: parsed.showTime !== false,
      };
    } catch (error) {
      console.error("[yvlu] 加载配置失败:", error);
    }
  }

  private saveConfig(): void {
    if (!this.configPath) {
      this.configPath = path.join(createDirectoryInAssets("yvlu"), "config.json");
    }
    fs.writeFileSync(this.configPath, JSON.stringify(this.config, null, 2), "utf8");
  }

  cmdHandlers: Record<string, (msg: Api.Message, trigger?: Api.Message) => Promise<void>> = {
    y: async (msg: Api.Message, trigger?: Api.Message) => {
      const rawText = (msg.message || "").trim();
      const args = rawText.split(/\s+/);
      const subCmd = args[1]?.toLowerCase();

      if (subCmd === "help" || subCmd === "h") {
        await msg.edit({ text: helpText, parseMode: "html" });
        return;
      }
      if (subCmd === "config") {
        await this.handleConfig(msg, args.slice(2));
        return;
      }
      if (subCmd === "theme" || subCmd === "progress" || subCmd === "time") {
        await this.handleConfig(msg, [subCmd, ...args.slice(2)]);
        return;
      }
      if (subCmd === "s") {
        await this.handleSaveStickerToSet(msg);
        return;
      }

      await this.handleGenerateQuote(msg, trigger, args, subCmd);
    },
  };

  private async handleConfig(msg: Api.Message, args: string[]): Promise<void> {
    this.loadConfig();
    if (args.length === 0) {
      const shortName = this.config.stickerSetShortName;
      const lines = [
        "<b>📋 YVLU 当前配置</b>",
        "",
        `<b>渲染模式:</b> <code>纯本地 (sharp + SVG)</code>`,
        `<b>外观主题:</b> <code>${this.config.theme === "light" ? "light (浅色)" : this.config.theme === "purple" ? "purple (暗紫)" : "dark (TG 暗夜蓝)"}</code>`,
        `<b>消息时间:</b> <code>${this.config.showTime !== false ? "开启" : "关闭"}</code>`,
        `<b>生成提示:</b> <code>${this.config.showProgress ? "开启" : "关闭"}</code>`,
        `<b>贴纸包名称:</b> <code>${htmlEscape(shortName || "(未设置)")}</code>`,
        shortName ? `<b>贴纸包链接:</b> t.me/addstickers/${htmlEscape(shortName)}` : "",
        "",
        `<code>${mainPrefix}y config sticker 名称</code>`,
        `<code>${mainPrefix}y theme dark|purple|light</code>`,
        `<code>${mainPrefix}y time on|off</code>`,
        `<code>${mainPrefix}y progress on|off</code>`,
      ].filter(Boolean);
      await msg.edit({ text: lines.join("\n"), parseMode: "html" });
      return;
    }

    const sub = args[0].toLowerCase();
    if (sub === "theme") {
      const raw = args[1]?.toLowerCase();
      const value = raw === "night" ? "dark" : raw;
      if (value !== "dark" && value !== "purple" && value !== "light") {
        await msg.edit({ text: `用法：<code>${mainPrefix}y theme dark|purple|light</code>`, parseMode: "html" });
        return;
      }
      this.config.theme = value;
      this.saveConfig();
      await msg.edit({ text: `✅ 语录主题已切换为 <code>${value}</code>`, parseMode: "html" });
      return;
    }

    if (sub === "time") {
      const value = args[1]?.toLowerCase();
      if (value !== "on" && value !== "off") {
        await msg.edit({ text: `用法：<code>${mainPrefix}y time on|off</code>`, parseMode: "html" });
        return;
      }
      this.config.showTime = value === "on";
      this.saveConfig();
      await msg.edit({ text: `✅ 消息时间戳已${this.config.showTime ? "开启" : "关闭"}` });
      return;
    }

    if (sub === "progress") {
      const value = args[1]?.toLowerCase();
      if (value !== "on" && value !== "off") {
        await msg.edit({ text: `用法：<code>${mainPrefix}y progress on|off</code>`, parseMode: "html" });
        return;
      }
      this.config.showProgress = value === "on";
      this.saveConfig();
      await msg.edit({ text: `✅ 生成提示已${this.config.showProgress ? "开启" : "关闭"}` });
      return;
    }

    if (sub === "sticker" || sub === "stickerset" || sub === "set") {
      const shortName = args.slice(1).join("_").trim();
      if (!shortName) {
        await msg.edit({ text: `用法：<code>${mainPrefix}y config sticker 贴纸包简称</code>`, parseMode: "html" });
        return;
      }
      if (!/^[a-zA-Z0-9_]{1,64}$/.test(shortName)) {
        await msg.edit({ text: "❌ 贴纸包简称只能包含 1–64 个字母、数字或下划线" });
        return;
      }
      this.config.stickerSetShortName = shortName;
      this.saveConfig();
      await msg.edit({
        text: `✅ 贴纸包名称已设置为 <code>${htmlEscape(shortName)}</code>\nt.me/addstickers/${htmlEscape(shortName)}`,
        parseMode: "html",
      });
      return;
    }

    await msg.edit({ text: `❌ 未知配置项：<code>${htmlEscape(sub)}</code>`, parseMode: "html" });
  }

  private async ensurePeerColors(client: NonNullable<Api.Message["client"]>, signal?: AbortSignal): Promise<void> {
    if (this.peerColorsLoaded) return;
    this.peerColorsLoaded = true;
    throwIfAborted(signal);
    try {
      const res = await client.invoke(new Api.help.GetPeerColors({ hash: 0 }));
      if (res instanceof Api.help.PeerColors) {
        for (const opt of res.colors) {
          if (!(opt instanceof Api.help.PeerColorOption)) continue;
          const lightNum = opt.colors instanceof Api.help.PeerColorSet ? opt.colors.colors[0] : undefined;
          const darkNum = opt.darkColors instanceof Api.help.PeerColorSet ? opt.darkColors.colors[0] : lightNum;
          if (darkNum !== undefined || lightNum !== undefined) {
            this.peerColorMap.set(opt.colorId, {
              dark: intToHexColor(darkNum ?? lightNum!),
              light: intToHexColor(lightNum ?? darkNum!),
            });
          }
        }
      }
    } catch (err) {
      if (isAbortError(err, signal)) throw err;
    }
  }

  private resolveSenderColorHex(sender: any, theme: QuoteTheme): string | undefined {
    const colorObj = sender?.color;
    if (colorObj instanceof Api.PeerColorCollectible) {
      const n = theme === "light" ? colorObj.accentColor : colorObj.darkAccentColor ?? colorObj.accentColor;
      return n !== undefined ? intToHexColor(n) : undefined;
    }
    if (colorObj instanceof Api.PeerColor && colorObj.color !== undefined) {
      const entry = this.peerColorMap.get(colorObj.color) ?? FALLBACK_PEER_COLORS[colorObj.color % FALLBACK_PEER_COLORS.length];
      return theme === "light" ? entry?.light : entry?.dark;
    }
    return undefined;
  }

  private async resolveViaBotUsername(
    client: NonNullable<Api.Message["client"]>,
    viaBotId: unknown,
    signal?: AbortSignal
  ): Promise<string | undefined> {
    if (!viaBotId) return undefined;
    const key = String(viaBotId);
    if (this.botUsernameCache.has(key)) return this.botUsernameCache.get(key);
    throwIfAborted(signal);
    try {
      const ent = await client.getEntity(viaBotId as any);
      const uname = (ent as { username?: string } | undefined)?.username;
      this.botUsernameCache.set(key, uname);
      return uname;
    } catch {
      this.botUsernameCache.set(key, undefined);
      return undefined;
    }
  }

  private async resolveCustomEmojis(
    client: NonNullable<Api.Message["client"]>,
    messages: QuoteMessageInput[],
    signal?: AbortSignal
  ): Promise<Map<string, Buffer>> {
    const ids = new Set<string>();
    for (const m of messages) {
      if (m.sender.statusEmojiId && !this.customEmojiCache.has(m.sender.statusEmojiId)) {
        ids.add(m.sender.statusEmojiId);
      }
      for (const r of m.reactions ?? []) {
        if (r.customEmojiId && !this.customEmojiCache.has(r.customEmojiId)) {
          ids.add(r.customEmojiId);
        }
      }
      for (const e of m.entities ?? []) {
        if (e.type === "custom_emoji" && e.customEmojiId && !this.customEmojiCache.has(e.customEmojiId)) {
          ids.add(e.customEmojiId);
        }
      }
    }
    if (ids.size > 0) {
      throwIfAborted(signal);
      try {
        const docs = await client.invoke(
          new Api.messages.GetCustomEmojiDocuments({
            documentId: Array.from(ids).map((id) => BigInt(id) as unknown as Api.long),
          })
        );
        for (const doc of docs) {
          throwIfAborted(signal);
          if (!(doc instanceof Api.Document)) continue;
          const docId = doc.id.toString();
          for (const opts of [{}, { thumb: 1 }] as Array<{ thumb?: number }>) {
            try {
              const buf = await client.downloadMedia(new Api.MessageMediaDocument({ document: doc }), opts);
              if (Buffer.isBuffer(buf) && buf.length > 0) {
                const png = await normalizeImageFrame(buf, signal);
                if (png) {
                  this.customEmojiCache.set(docId, png);
                  break;
                }
              }
            } catch (err) {
              if (isAbortError(err, signal)) throw err;
            }
          }
        }
      } catch (err) {
        if (isAbortError(err, signal)) throw err;
      }
    }
    return new Map(this.customEmojiCache);
  }

  private async buildReplyBlock(
    client: NonNullable<Api.Message["client"]>,
    message: Api.Message,
    signal?: AbortSignal
  ): Promise<QuoteReplyBlock | undefined> {
    throwIfAborted(signal);
    const header = message.replyTo as (Api.MessageReplyHeader & { quote?: boolean; quoteText?: string; quoteEntities?: Api.TypeMessageEntity[] }) | undefined;
    if (!header) return undefined;

    if (header.quote && header.quoteText) {
      let name = "unknown";
      let chatId: number | undefined;
      try {
        const repliedMsg = await message.getReplyMessage();
        const sender = repliedMsg ? await repliedMsg.getSender() : undefined;
        if (sender) {
          chatId = Number((sender as { id?: unknown }).id) || undefined;
          name = entityDisplayName(sender);
        }
      } catch {}
      const revived = reviveEntities(header.quoteEntities) as Api.TypeMessageEntity[] | undefined;
      return { name, text: header.quoteText, entities: convertEntities(revived), chatId };
    }

    if (header.replyToMsgId) {
      try {
        const repliedMsg = await message.getReplyMessage();
        if (!repliedMsg?.message) return undefined;
        const sender = await repliedMsg.getSender().catch(() => undefined);
        const theme = this.config.theme ?? "dark";
        return {
          name: sender ? entityDisplayName(sender) : "unknown",
          text: repliedMsg.message,
          entities: convertEntities(repliedMsg.entities),
          chatId: sender ? Number((sender as { id?: unknown }).id) || undefined : undefined,
          accentColorHex: sender ? this.resolveSenderColorHex(sender, theme) : undefined,
        };
      } catch {
        return undefined;
      }
    }
    return undefined;
  }

  private async handleGenerateQuote(
    msg: Api.Message,
    trigger: Api.Message | undefined,
    args: string[],
    subCmd: string | undefined
  ): Promise<void> {
    const signal = getCommandSignal();
    let count = 1;
    let pickPositions: number[] | undefined;
    let includeReply = false;
    let customText: string | undefined;
    let customName: string | undefined;
    let customTag: string | undefined;

    try {
      if (subCmd === "pick") {
        if (args.length !== 3) throw new Error(`用法：${mainPrefix}y pick 1,6,8（序号之间用逗号，不加空格）`);
        pickPositions = parsePickPositions(args[2]);
        count = pickPositions[pickPositions.length - 1];
      } else if (subCmd === "name" || subCmd === "tag" || subCmd === "as") {
        const value = (msg.message || "").replace(/^\S+\s+\S+\s*/, "");
        if (subCmd === "name") {
          const parsed = parseOverrideAndText(value, "名字");
          customName = parsed.override;
          customText = parsed.text;
        } else if (subCmd === "tag") {
          const parsed = parseOverrideAndText(value, "标签");
          customTag = parsed.override;
          customText = parsed.text;
        } else {
          const sep = value.indexOf("|");
          if (sep < 0) throw new Error(`用法：${mainPrefix}y as 名字 | 标签 [自定义文字]`);
          customName = parseQuoteOverride(value.slice(0, sep), "名字");
          const parsed = parseOverrideAndText(value.slice(sep + 1), "标签");
          customTag = parsed.override;
          customText = parsed.text;
        }
      } else if (!args[1] || /^\d+$/.test(args[1])) {
        count = parseInt(args[1] || "1", 10) || 1;
      } else if (subCmd === "r") {
        includeReply = true;
        count = parseInt(args[2] || "1", 10) || 1;
      } else {
        customText = (msg.message || "").replace(/^\S+\s+/, "");
      }
    } catch (error) {
      await msg.edit({ text: `❌ ${error instanceof Error ? error.message : "参数无效"}` });
      return;
    }

    const replied = await msg.getReplyMessage();
    if (!replied) {
      await msg.edit({ text: "请回复一条消息" });
      return;
    }
    if (!pickPositions && (count < 1 || count > MAX_COUNT)) {
      await msg.edit({ text: `最多支持连续 ${MAX_COUNT} 条消息` });
      return;
    }

    this.loadConfig();
    const client = msg.client ?? (await getGlobalClient());
    if (!client) {
      await msg.edit({ text: "❌ 未找到可用的 Telegram 客户端" });
      return;
    }

    let progressMsg: Api.Message | undefined;
    if (this.config.showProgress) {
      progressMsg = await msg.respond({ message: "正在本地生成语录贴纸..." }).catch(() => undefined);
    }

    try {
      throwIfAborted(signal);
      let messages = await client.getMessages(replied.peerId, {
        offsetId: replied.id - 1,
        limit: pickPositions ? count : count > 1 ? count + 5 : 1,
        reverse: true,
        ...(pickPositions ? { maxId: msg.id } : {}),
      });

      if (pickPositions) {
        const ordered = Array.from(
          new Map(
            [replied, ...messages]
              .filter((m) => m.id >= replied.id && m.id < msg.id && !(m instanceof Api.MessageService))
              .map((m) => [m.id, m])
          ).values()
        ).sort((a, b) => a.id - b.id);
        messages = selectPickedMessages(ordered, pickPositions) as typeof messages;
      } else {
        const filtered = Array.from(
          new Map(
            [replied, ...messages]
              .filter((m) => m.id >= replied.id && !(m instanceof Api.MessageService))
              .map((m) => [m.id, m])
          ).values()
        )
          .sort((a, b) => a.id - b.id)
          .slice(0, count);
        messages = filtered as typeof messages;
      }

      if (!messages || messages.length === 0) {
        await msg.edit({ text: "未找到消息" });
        return;
      }

      const items: QuoteMessageInput[] = [];
      let prevSenderKey: string | null = null;
      const tagCache = new Map<string, { tag: string; role: "owner" | "admin" | "member" } | undefined>();
      const avatarCache = new Map<string, Buffer | undefined>();
      const theme = this.config.theme ?? "dark";
      await this.ensurePeerColors(client, signal);

      for (let i = 0; i < messages.length; i++) {
        throwIfAborted(signal);
        const message = messages[i];
        let sender: any = await message.getSender().catch(() => undefined);
        if (!sender) {
          const peer = message.peerId || message.fromId;
          if (peer) sender = await client.getEntity(peer).catch(() => undefined);
        }

        let forwardedFrom: string | undefined;
        if (message.fwdFrom) {
          let fwdSender: any = message.forward?.sender || message.forward?.chat;
          if (!fwdSender) fwdSender = await message.forward?.getSender().catch(() => undefined);
          if (!fwdSender) fwdSender = await resolveForwardSender(message.fwdFrom, client);
          if (fwdSender) {
            const fwdName = entityDisplayName(fwdSender);
            if (!sender) sender = fwdSender;
            else if (fwdName && fwdName !== "未知来源") forwardedFrom = fwdName;
          }
        } else if (sender instanceof Api.User && sender.min && (message.fromId || message.peerId)) {
          sender = (await client.getEntity(message.fromId || message.peerId).catch(() => sender)) ?? sender;
        }
        if (!sender) {
          await msg.edit({ text: "无法获取消息发送者信息" });
          return;
        }

        const nowSec = Math.floor(Date.now() / 1000);
        const rawEmojiStatus = sender.emojiStatus;
        let statusEmojiId: string | undefined;
        if (rawEmojiStatus instanceof Api.EmojiStatus || rawEmojiStatus instanceof Api.EmojiStatusCollectible) {
          if (!rawEmojiStatus.until || rawEmojiStatus.until > nowSec) {
            statusEmojiId = rawEmojiStatus.documentId?.toString();
          }
        }
        const isPremium = Boolean(sender.premium);
        const isVerified = Boolean(sender.verified);
        const nameColorHex = this.resolveSenderColorHex(sender, theme);
        const viaBot = i === 0 && customName ? undefined : await this.resolveViaBotUsername(client, message.viaBotId, signal);

        const rawId = sender.id?.toString();
        const senderKey = rawId || String(hashCode(entityDisplayName(sender) || `u_${i}`));
        const showAvatar = senderKey !== prevSenderKey;
        prevSenderKey = senderKey;

        const tagKey = `${message.peerId?.constructor?.name}:${getPeerNumericId(message.peerId)}:${message.fromId instanceof Api.PeerUser ? message.fromId.userId : "anon"}`;
        if (!message.fwdFrom && !tagCache.has(tagKey)) {
          tagCache.set(tagKey, await getGroupSenderTag(client, message));
        }
        const groupTag = message.fwdFrom ? undefined : tagCache.get(tagKey);

        let avatarBuf: Buffer | undefined;
        if (showAvatar) {
          if (!avatarCache.has(senderKey)) {
            let downloaded: Buffer | undefined;
            for (const source of [sender, ...(!message.fwdFrom && message.fromId ? [message.fromId] : [])]) {
              throwIfAborted(signal);
              try {
                const buf = await client.downloadProfilePhoto(source, { isBig: false });
                if (Buffer.isBuffer(buf) && buf.length > 0) {
                  downloaded = buf;
                  break;
                }
              } catch {}
            }
            avatarCache.set(senderKey, downloaded);
          }
          avatarBuf = avatarCache.get(senderKey);
        }

        let text = message.message || "";
        let entities = message.entities;
        if (i === 0) {
          const replyHeader = (trigger || msg).replyTo as { quoteText?: string; quoteEntities?: Api.TypeMessageEntity[] } | undefined;
          if (customText) {
            text = customText;
            entities = [];
          } else if (replyHeader?.quoteText) {
            text = replyHeader.quoteText;
            entities = reviveEntities(replyHeader.quoteEntities) as Api.TypeMessageEntity[] | undefined;
          }
        }

        const replyBlock = includeReply ? await this.buildReplyBlock(client, message, signal) : undefined;
        const { buffer: mediaBuf, isSticker, isVideo, durationSec } = await extractMessageMediaFrame(message, signal);
        const isStandaloneSticker = messages.length === 1 && isSticker && !text;

        const reactions: QuoteReaction[] = [];
        if (message.reactions instanceof Api.MessageReactions) {
          for (const rc of message.reactions.results) {
            if (rc.reaction instanceof Api.ReactionEmoji) {
              reactions.push({ emoji: rc.reaction.emoticon, count: rc.count, chosen: rc.chosenOrder !== undefined });
            } else if (rc.reaction instanceof Api.ReactionCustomEmoji) {
              reactions.push({
                customEmojiId: rc.reaction.documentId.toString(),
                count: rc.count,
                chosen: rc.chosenOrder !== undefined,
              });
            }
          }
        }

        const displayName = i === 0 && customName ? customName : entityDisplayName(sender);
        const senderTag = i === 0 && customTag ? customTag : groupTag?.tag;
        const timestampText = this.config.showTime !== false
          ? formatMessageTime(message.date, message.editDate, message.editHide)
          : undefined;

        items.push({
          sender: {
            id: rawId ? Number(rawId) || hashCode(rawId) : hashCode(displayName),
            name: displayName,
            firstName: i === 0 && customName ? customName : sender.firstName || sender.title,
            lastName: i === 0 && customName ? "" : sender.lastName,
            avatar: avatarBuf,
            senderTag: showAvatar ? senderTag : undefined,
            senderTagRole: customTag && i === 0 ? (groupTag?.role ?? "admin") : groupTag?.role,
            isPremium,
            isVerified,
            statusEmojiId,
            nameColorHex: i === 0 && customName ? undefined : nameColorHex,
          },
          showAvatar,
          text,
          entities: convertEntities(entities),
          media: mediaBuf,
          isStandaloneSticker,
          isVideoMedia: isVideo,
          mediaDurationSec: durationSec,
          reply: replyBlock,
          forwardedFrom: i === 0 && customName ? undefined : forwardedFrom,
          viaBot,
          timestampText,
          reactions,
        });
      }

      const customEmojis = await this.resolveCustomEmojis(client, items, signal);
      const webpBuffer = await renderQuoteSticker(items, {
        theme: this.config.theme,
        emojiCacheDir: path.join(createDirectoryInAssets("yvlu"), "emoji"),
        signal,
        customEmojis,
      });

      throwIfAborted(signal);
      const { width, height } = getWebpSize(webpBuffer);
      const tmpStickerPath = path.join(os.tmpdir(), `yvlu_${Date.now()}_${Math.random().toString(36).slice(2)}.webp`);
      try {
        fs.writeFileSync(tmpStickerPath, webpBuffer);
        await client.sendFile(msg.peerId, {
          file: tmpStickerPath,
          forceDocument: false,
          replyTo: replied.id,
          attributes: [
            new Api.DocumentAttributeSticker({
              alt: "📝",
              stickerset: new Api.InputStickerSetEmpty(),
            }),
            new Api.DocumentAttributeImageSize({ w: width, h: height }),
            new Api.DocumentAttributeFilename({ fileName: "sticker.webp" }),
          ],
        });
      } finally {
        try { fs.unlinkSync(tmpStickerPath); } catch {}
      }
    } catch (error) {
      if (isAbortError(error, signal)) throw error;
      console.error("[yvlu] 语录生成失败:", error);
      await msg.edit({ text: `❌ 语录生成失败：${error instanceof Error ? error.message : String(error)}` });
    } finally {
      if (progressMsg) {
        await progressMsg.delete({ revoke: true }).catch(() => undefined);
      }
    }
  }

  private async handleSaveStickerToSet(msg: Api.Message): Promise<void> {
    this.loadConfig();
    const shortName = this.config.stickerSetShortName.trim();
    if (!shortName) {
      await msg.edit({
        text: `❌ 未配置贴纸包！请先执行 <code>${mainPrefix}y config sticker &lt;简称&gt;</code>`,
        parseMode: "html",
      });
      return;
    }

    const replied = await msg.getReplyMessage();
    if (!replied?.media) {
      await msg.edit({ text: "❌ 请回复一张贴纸或图片" });
      return;
    }

    const client = msg.client ?? (await getGlobalClient());
    if (!client) {
      await msg.edit({ text: "❌ 未找到可用的 Telegram 客户端" });
      return;
    }

    let isSticker = false;
    let isPhoto = false;
    let inputStickerDoc: Api.TypeInputDocument | undefined;

    if (replied.media instanceof Api.MessageMediaDocument) {
      const doc = replied.media.document;
      if (doc instanceof Api.Document) {
        isSticker = doc.attributes.some((a) => a instanceof Api.DocumentAttributeSticker);
        if (isSticker) {
          inputStickerDoc = new Api.InputDocument({
            id: doc.id,
            accessHash: doc.accessHash,
            fileReference: doc.fileReference,
          });
        }
      }
    } else if (replied.media instanceof Api.MessageMediaPhoto) {
      isPhoto = true;
    }

    if (!isSticker && !isPhoto) {
      await msg.edit({ text: "❌ 不支持的媒体类型，请回复贴纸或图片" });
      return;
    }

    let docToAdd: Api.TypeInputDocument;
    if (isSticker && inputStickerDoc) {
      docToAdd = inputStickerDoc;
    } else {
      const downloaded = await replied.downloadMedia();
      if (!Buffer.isBuffer(downloaded)) {
        await msg.edit({ text: "❌ 图片下载失败" });
        return;
      }
      const png = await sharp(downloaded).resize(512, 512, { fit: "inside", withoutEnlargement: true }).png().toBuffer();
      const upload = Object.assign(png, { name: "sticker.png" });
      const uploaded = await client.uploadFile({ file: upload as unknown as File, workers: 1 });
      docToAdd = uploaded as unknown as Api.TypeInputDocument;
    }

    let exists = false;
    try {
      const res = await client.invoke(
        new Api.messages.GetStickerSet({
          stickerset: new Api.InputStickerSetShortName({ shortName }),
          hash: 0,
        })
      );
      exists = res instanceof Api.messages.StickerSet;
    } catch (error: any) {
      if (error?.errorMessage !== "STICKERSET_INVALID") throw error;
    }

    const item = new Api.InputStickerSetItem({ document: docToAdd, emoji: "📝" });
    if (!exists) {
      const me = await client.getMe();
      await client.invoke(
        new Api.stickers.CreateStickerSet({
          userId: me,
          title: shortName,
          shortName,
          stickers: [item],
        })
      );
      await msg.edit({ text: `✅ 已创建贴纸包并添加首图！\nt.me/addstickers/${shortName}` });
      return;
    }

    await client.invoke(
      new Api.stickers.AddStickerToSet({
        stickerset: new Api.InputStickerSetShortName({ shortName }),
        sticker: item,
      })
    );
    await msg.edit({ text: `✅ 已添加到贴纸包！\nt.me/addstickers/${shortName}` });
  }
}

export default new YvluPlugin();
