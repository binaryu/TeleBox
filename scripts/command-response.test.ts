import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import bigInt from "big-integer";
import { Api } from "teleproto";
import { RPCError } from "teleproto/errors";
import type { SendMessageParams } from "teleproto/client/messages";
import { installMessageBehaviour } from "teleproto/tl/custom/message";
import { bufferCommandResponse, getCommandDeleteMs, isCommandResponse } from "../src/utils/commandResponse";
import { registerRuntimeAccess } from "../src/utils/runtimeAccess";
import { runCommandTask, stopCommandTasks } from "../src/utils/commandTasks";
import { callModel } from "../src/utils/agentProvider";
import type { TeleBoxRuntime } from "../src/utils/runtimeManager";

installMessageBehaviour();

function fixture(rejectSend?: (options: SendMessageParams) => void) {
  const peer = new Api.InputPeerChannel({ channelId: bigInt(200), accessHash: bigInt(300) });
  const peerId = new Api.PeerChannel({ channelId: peer.channelId });
  const makeMessage = (id: number, text: string, replyTo?: Api.MessageReplyHeader) =>
    new Api.Message({ id, peerId, message: text, replyTo, date: 0, out: true });
  const makeClient = () => {
    const sent: SendMessageParams[] = [];
    const attachments: SendMessageParams[] = [];
    const calls: string[] = [];
    const client = {
      sendMessage: async (entity: unknown, options: SendMessageParams) => {
        calls.push("send");
        assert.equal(entity, peer);
        rejectSend?.(options);
        sent.push(options);
        const response = makeMessage(100 + sent.length, String(options.message ?? ""));
        assert.ok(isCommandResponse(response), "an update dispatched before the send returns must not trigger a command");
        return response;
      },
      sendFile: async (_entity: unknown, options: SendMessageParams) => {
        calls.push("file");
        attachments.push(options);
      },
      editMessage: async () => { calls.push("edit other message"); },
      deleteMessages: async (entity: unknown, ids: number[], options: { revoke: boolean }) => {
        calls.push("delete");
        assert.equal(entity, peer);
        assert.equal(ids.length, 1);
        assert.deepEqual(options, { revoke: true });
      },
    };
    return { sent, attachments, calls, client };
  };
  const original = makeClient();
  let current = original;
  registerRuntimeAccess({
    tryGetCurrentRuntime: () => ({ client: current.client }),
    getCurrentGeneration: () => 1,
    getGlobalClient: async () => current.client,
    reloadRuntime: async () => {},
    startRuntime: async () => {},
  });
  function command(text: string, topic?: boolean, id = 9) {
    const replyTo = topic ? new Api.MessageReplyHeader({ replyToMsgId: 7, replyToTopId: 4, forumTopic: true }) : undefined;
    return Object.assign(makeMessage(id, text, replyTo), { _client: original.client, _inputChat: peer });
  }
  return { original, command, peer, makeMessage, reload: () => (current = makeClient()) };
}

test("delete the command first and send only the final result", async () => {
  const { original, command } = fixture();
  const msg = command(".ping");
  const response = await bufferCommandResponse(msg);
  assert.deepEqual(original.calls, ["delete"]);
  assert.ok((getCommandDeleteMs(response.message) ?? 0) > 0);
  assert.equal(getCommandDeleteMs(msg), undefined);
  assert.equal(response.message.text, ".ping");
  assert.equal(await response.message.edit({ text: "working" }), response.message);
  await response.message.edit({ text: "done" });
  await response.message.delete(); // Legacy cleanup must not delete the result.
  assert.deepEqual(original.calls, ["delete"]);
  const result = await response.flush();
  assert.equal(result?.message, "done");
  assert.notEqual(result?.id, msg.id);
  assert.deepEqual(original.calls, ["delete", "send"]);
  assert.deepEqual(original.sent.map((m) => m.message), ["done"]);
  assert.ok(result && isCommandResponse(result));
  await response.flush();
  assert.equal(original.sent.length, 1);
});

test("preserve alias text, replies, forum topics and raw rich text across reload", async () => {
  const { original, command, peer, makeMessage, reload } = fixture();
  const parent = makeMessage(7, "parent");
  const msg = command("。alias", true);
  msg.getReplyMessage = async () => {
    original.calls.push("read reply");
    return parent;
  };
  const alias = Object.create(Object.getPrototypeOf(msg), Object.getOwnPropertyDescriptors(msg)) as Api.Message;
  Object.defineProperty(alias, "text", { value: "。reload" });
  const response = await bufferCommandResponse(msg, alias);
  assert.equal(response.message.text, "。reload");
  assert.equal(await response.message.getReplyMessage(), parent);
  await response.message.client?.editMessage(peer, { message: msg.id, text: "old progress" });
  const rich = new Api.InputRichMessageMarkdown({ markdown: "**done**" });
  await response.message.client?.invoke(new Api.messages.EditMessage({ peer, id: msg.id, message: "done", richMessage: rich }));
  await response.message.client?.editMessage(peer, { message: 7, text: "intentional edit of another message" });
  const fresh = reload();
  await response.flush();
  assert.deepEqual(original.calls, ["read reply", "delete", "edit other message"]);
  assert.deepEqual(fresh.calls, ["send"]);
  assert.equal(fresh.sent[0].message, "done");
  assert.equal(fresh.sent[0].richMessage, rich);
  assert.equal(fresh.sent[0].replyTo, 7);
  assert.equal(fresh.sent[0].topMsgId, 4);
});

test("send actual pages in order without replying to the deleted command ID", async () => {
  const { command, original } = fixture();
  const response = await bufferCommandResponse(command(".help"));
  await response.message.edit({ text: "first page" });
  await response.message.reply({ message: "second page" });
  await response.flush();
  assert.deepEqual(original.calls, ["delete", "send", "send"]);
  assert.deepEqual(original.sent.map((m) => [m.message, m.replyTo]), [["first page", undefined], ["second page", 101]]);
});

test("retry a rejected rich reply as plain text even if its reply target was deleted", async () => {
  const request = new Api.messages.SendMessage({ peer: new Api.InputPeerSelf(), message: "done" });
  const { command, original } = fixture((options) => {
    if (options.replyTo) throw new RPCError("MESSAGE_ID_INVALID", request, 400);
    if (options.richMessage) throw new RPCError("RICH_MESSAGE_INVALID", request, 400);
  });
  const response = await bufferCommandResponse(command(".ai", true));
  await response.message.edit({ text: "done", richMessage: new Api.InputRichMessageMarkdown({ markdown: "**done**" }) });
  await response.flush();
  assert.equal(original.sent.length, 1);
  assert.equal(original.sent[0].message, "done");
  assert.equal(original.sent[0].richMessage, undefined);
  assert.equal(original.sent[0].replyTo, undefined);
  assert.equal(original.sent[0].topMsgId, 4);
});

test("detect oversized text before returning so a plugin can send a file", async () => {
  const { command, original } = fixture();
  const response = await bufferCommandResponse(command(".entity"));
  await assert.rejects(response.message.edit({ text: "a".repeat(4097) }), /MESSAGE_TOO_LONG/);
  await response.message.reply({ file: Buffer.from("complete JSON") });
  await response.flush();
  assert.deepEqual(original.calls, ["delete", "send"]);
  assert.ok(Buffer.isBuffer(original.sent[0].file));
});

test("a file result followed by explicit deletion discards its buffered status", async () => {
  const { command, original } = fixture();
  const msg = command(".persona", true);
  const response = await bufferCommandResponse(msg);
  await response.message.edit({ text: "working" });
  await response.message.client?.sendFile(msg.peerId, { replyTo: msg.id, file: Buffer.from("result") });
  await response.message.delete();
  await response.flush();
  assert.deepEqual(original.calls, ["delete", "file"]);
  assert.equal(original.attachments[0].replyTo, 7);
  assert.equal(original.attachments[0].topMsgId, 4);
});

test("manual stop closes the in-flight model HTTP request without retry", { timeout: 4000 }, async () => {
  let started!: () => void;
  let closed!: () => void;
  const began = new Promise<void>(resolve => { started = resolve; });
  const socketClosed = new Promise<void>(resolve => { closed = resolve; });
  let requests = 0;
  const server = createServer((_request, response) => {
    requests++;
    response.once("close", closed);
    started();
  });
  server.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const task = runCommandTask({}, () => callModel({
      name: "test", type: "openai", model: "test", api_key: "test",
      base_url: `http://127.0.0.1:${address.port}`, auth_method: "bearer",
    }, [{ role: "user", content: "test" }], [], 2000));
    const rejected = assert.rejects(task, { name: "CommandInterrupted", kind: "stop" });
    await began;
    assert.equal(stopCommandTasks().requested, 1);
    await rejected;
    await socketClosed;
    assert.equal(requests, 1);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("dispatcher handles outgoing commands, global stop and one timeout receipt", async () => {
  const { original, command } = fixture();
  const cwd = process.cwd();
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "telebox-command-dispatch-"));
  try {
    fs.mkdirSync(path.join(sandbox, "src/plugin"), { recursive: true });
    fs.mkdirSync(path.join(sandbox, "plugins"));
    fs.writeFileSync(path.join(sandbox, "src/plugin/check.ts"), `
      export default { description: "test", cmdHandlers: { check: async (msg) => {
        await msg.edit({ text: "working" });
        await msg.edit({ text: "final: " + msg.message });
      } } };
    `);
    fs.copyFileSync(path.join(cwd, "src/plugin/stop.ts"), path.join(sandbox, "src/plugin/stop.ts"));
    const slowFile = path.join(sandbox, "src/plugin/slow.ts");
    fs.writeFileSync(slowFile, `
      import { getCommandSignal } from "@utils/commandTasks";
      export const started = Promise.withResolvers();
      export const release = Promise.withResolvers();
      export const settled = Promise.withResolvers();
      export const protectedStarted = Promise.withResolvers();
      export const protectedRelease = Promise.withResolvers();
      export default { description: "test", commandTasks: { slow: {}, expire: { timeoutMs: 20 } }, cmdHandlers: {
        slow: async (msg) => {
          await msg.edit({ text: "working" });
          started.resolve();
          await release.promise;
          try { await msg.respond({ message: "unexpected late result" }); }
          finally { settled.resolve(getCommandSignal()?.aborted); }
        },
        expire: async (msg) => {
          const signal = getCommandSignal();
          await msg.edit({ text: "working" });
          await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
          await msg.reply({ message: "unexpected late timeout result" });
        },
        protectedjob: async (msg) => {
          protectedStarted.resolve();
          await protectedRelease.promise;
          await msg.edit({ text: "protected finished" });
        },
      } };
    `);
    process.chdir(sandbox);
    const manager = require("../src/utils/pluginManager") as typeof import("../src/utils/pluginManager");
    manager.setPrefixes([".", "。"]);
    let dispatch!: (event: { message: Api.Message }) => Promise<void>;
    const runtime = { generation: 1, client: original.client, context: {
      trackListener: (_add: unknown, _remove: unknown, handler: typeof dispatch, options: { label: string }) => {
        if (options.label === "root:new-message") dispatch = handler;
      },
    } } as unknown as TeleBoxRuntime;
    await manager.loadPluginsForRuntime(runtime);
    assert.equal(manager.getCommandFromMessage(".check"), "check");
    await dispatch({ message: command("hello") });
    await dispatch({ message: command(".unknown") });
    const incoming = command(".check");
    incoming.out = false;
    await dispatch({ message: incoming });
    assert.deepEqual(original.calls, []);
    const outgoing = command("。check");
    await dispatch({ message: outgoing });
    await dispatch({ message: outgoing });
    assert.deepEqual(original.calls, ["delete", "send"]);
    assert.deepEqual(original.sent.map((m) => m.message), ["final: 。check"]);

    const slow = require(slowFile);
    const running = dispatch({ message: command(".slow", false, 10) });
    const protectedJob = dispatch({ message: command(".protectedjob", false, 11) });
    await Promise.all([slow.started.promise, slow.protectedStarted.promise]);
    await manager.dealCommandPluginWithMessage({
      cmd: "stop", msg: command(".stop", false, 12), trigger: incoming, telegramCommand: true,
    });
    assert.equal(original.sent.length, 1, "a delegated command cannot stop work");
    await dispatch({ message: command(".stop", false, 13) });
    await running;
    assert.match(String(original.sent[1].message), /已向 1 个任务.*\n1 个任务不支持安全取消/);
    slow.release.resolve();
    assert.equal(await slow.settled.promise, true);
    slow.protectedRelease.resolve();
    await protectedJob;
    await dispatch({ message: command(".expire", false, 14) });
    assert.deepEqual(original.sent.slice(2).map(m => m.message), ["protected finished", "⏱ 指令执行超时（1 秒）"]);
  } finally {
    process.chdir(cwd);
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});
