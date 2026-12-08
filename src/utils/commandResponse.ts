import { Api } from "teleproto";
import type { EntityLike } from "teleproto/define";
import type { SendMessageParams } from "teleproto/client/messages";
import { getPeerId } from "teleproto/Utils";
import { RPCError } from "teleproto/errors";
import { tryGetCurrentRuntime } from "./runtimeAccess";
import { getCommandSignal } from "./commandTasks";

export function commandReplyTarget(msg: Api.Message) {
  const reply = msg.replyTo;
  const topMsgId = reply?.forumTopic ? reply.replyToTopId ?? reply.replyToMsgId : undefined;
  return { replyTo: reply?.replyToMsgId, topMsgId };
}

const bufferedCommands = new WeakMap<Api.Message, number | undefined>();
export const hasBufferedCommandResponse = (msg: Api.Message) => bufferedCommands.has(msg);
export const getCommandDeleteMs = (msg: Api.Message) => bufferedCommands.get(msg);

// The send RPC can dispatch an outgoing update before sendMessage returns its ID.
const sending = new Map<string, number>();
const sent = new Set<string>();
const key = (chatId: unknown, value: string | number) => `${chatId}:${value}`;
export function isCommandResponse(msg: Api.Message): boolean {
  return sent.has(key(msg.chatId, msg.id)) || sending.has(key(msg.chatId, msg.message));
}

function plainText(client: NonNullable<Api.Message["client"]>, options: SendMessageParams): string {
  const text = typeof options.message === "string" ? options.message : "";
  if (!text || options.parseMode === false || options.formattingEntities) return text;
  const parser = options.parseMode ? client._sanitizeParseMode(options.parseMode) : client.parseMode;
  return parser ? parser.parse(text)[0] : text;
}

const rpcCode = (error: unknown) => error instanceof RPCError ? error.errorMessage : String(error);

/** Scope legacy command edits to this invocation; never patch shared Telegram methods. */
export async function bufferCommandResponse(msg: Api.Message, command = msg) {
  const client = msg.client;
  if (!client) throw new Error("指令没有可用的 Telegram 客户端");
  const peer = await msg.getInputChat().catch(() => undefined) ?? msg.chatId ?? msg.peerId;
  const replyTarget = commandReplyTarget(msg);
  const originalReply = msg.replyToMsgId !== undefined
    ? await msg.getReplyMessage().catch(() => undefined)
    : undefined;
  let deleteMs: number | undefined;
  const deleteStart = performance.now();
  try {
    await msg.delete({ revoke: true });
    deleteMs = performance.now() - deleteStart;
  } catch (error) {
    // Do not fall back to editing the command, even if Telegram forbids deleting it.
    console.warn("[CMD] Failed to delete original command:", error);
  }

  let pending: SendMessageParams | undefined;
  let lastSent: Api.Message | undefined;
  let sentAttachment = false;
  async function send(options: SendMessageParams) {
    getCommandSignal()?.throwIfAborted();
    const active = tryGetCurrentRuntime()?.client as typeof client;
    const transport = active ?? client!;
    const params = { ...replyTarget, ...options };
    const text = plainText(transport, params);
    const pendingKey = key(msg.chatId, text);
    sending.set(pendingKey, (sending.get(pendingKey) ?? 0) + 1);
    const sendToTarget = async (params: SendMessageParams) => {
      getCommandSignal()?.throwIfAborted();
      try {
        return await transport.sendMessage(peer, params);
      } catch (error) {
        // A command can itself remove the message it was replying to.
        if (!params.replyTo || !/MESSAGE_ID_INVALID|MSG_ID_INVALID/.test(rpcCode(error))) throw error;
        getCommandSignal()?.throwIfAborted();
        return transport.sendMessage(peer, { ...params, replyTo: undefined });
      }
    };
    try {
      let result: Api.Message;
      try {
        result = await sendToTarget(params);
      } catch (error) {
        // The plugin has returned, so its old edit-time formatting fallback cannot run.
        const code = rpcCode(error);
        const formatted = params.richMessage || params.formattingEntities || params.parseMode !== false;
        const rejectedFormat = /ENTIT(?:Y|IES)_[A-Z_]+|RICH_(?:MESSAGE|TEXT)_[A-Z_]+/.test(code)
          || (params.richMessage && code.includes("MESSAGE_TOO_LONG"));
        if (!text || !formatted || !rejectedFormat) throw error;
        result = await sendToTarget({
          ...params,
          message: text,
          parseMode: false,
          formattingEntities: undefined,
          richMessage: undefined,
        });
      }
      if (result && sent.add(key(msg.chatId, result.id)).size > 512) {
        sent.delete(sent.values().next().value!);
      }
      return result;
    } finally {
      const count = sending.get(pendingKey)!;
      if (count > 1) sending.set(pendingKey, count - 1);
      else sending.delete(pendingKey);
    }
  }
  async function flush() {
    getCommandSignal()?.throwIfAborted();
    if (pending) {
      const options = pending;
      pending = undefined;
      lastSent = await send(options);
    }
    return lastSent;
  }

  const view: Api.Message = Object.create(Object.getPrototypeOf(command), Object.getOwnPropertyDescriptors(command));
  const edit: Api.Message["edit"] = async ({ text, linkPreview = false, ...options }) => {
    getCommandSignal()?.throwIfAborted();
    const output = { ...options, message: text, linkPreview };
    // Keep legacy file fallbacks usable before the handler returns.
    if (!options.file && !options.richMessage && text && text.length > 4096 &&
        Array.from(plainText(client, output)).length > 4096) {
      throw new Error("MESSAGE_TOO_LONG");
    }
    pending = output;
    return view;
  };
  function isCommandPeer(entity: EntityLike): boolean {
    if (entity === peer || entity === msg.peerId) return true;
    try {
      return getPeerId(typeof entity === "number" ? String(entity) : entity) === String(msg.chatId);
    } catch {
      return false;
    }
  }
  const scopedClient = new Proxy(client, {
    get(target, prop) {
      if (prop === "editMessage") {
        const method: typeof target.editMessage = async (entity, { message, ...options }) => {
          getCommandSignal()?.throwIfAborted();
          return (typeof message === "number" ? message : message.id) === msg.id && isCommandPeer(entity)
            ? edit(options) as Promise<Api.Message>
            : target.editMessage(entity, { message, ...options });
        };
        return method;
      }
      if (prop === "invoke") {
        return async (request: Parameters<typeof target.invoke>[0], dcId?: number) => {
          getCommandSignal()?.throwIfAborted();
          if (request instanceof Api.messages.EditMessage && request.id === msg.id && isCommandPeer(request.peer)) {
            return edit({
              text: request.message,
              richMessage: request.richMessage,
              formattingEntities: request.entities,
              linkPreview: !request.noWebpage,
              parseMode: false,
            });
          }
          return target.invoke(request, dcId);
        };
      }
      if (prop === "sendMessage" || prop === "sendFile") {
        return async (entity: EntityLike, options?: SendMessageParams) => {
          getCommandSignal()?.throwIfAborted();
          const sameChat = isCommandPeer(entity);
          if (options && sameChat &&
              (options.replyTo === msg.id || (options.replyTo instanceof Api.Message && options.replyTo.id === msg.id))) {
            options = { ...options, ...replyTarget };
          }
          if (prop === "sendMessage") return target.sendMessage(entity, options);
          const attachment = await target.sendFile(entity, options as Parameters<typeof target.sendFile>[1]);
          if (sameChat) sentAttachment = true;
          return attachment;
        };
      }
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  Object.defineProperties(view, {
    client: { value: scopedClient },
    edit: { value: edit, configurable: true },
    delete: { value: async () => {
      // Plugins that finish with a file can explicitly discard their old status.
      if (sentAttachment) pending = undefined;
      return [];
    } },
    deleteWithDelay: { value: async () => [] },
    getReplyMessage: { value: () => originalReply ? Promise.resolve(originalReply) : msg.getReplyMessage() },
    respond: { value: (options: SendMessageParams) => send(options) },
    reply: { value: async (options: SendMessageParams) => {
      const anchor = await flush();
      return send(anchor ? { ...options, replyTo: anchor.id } : options);
    } },
  });
  bufferedCommands.set(view, deleteMs);
  return { message: view, flush };
}
