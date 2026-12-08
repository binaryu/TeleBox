# TeleBox 开发与插件编写约束

本仓库为自维护版本（`https://github.com/binaryu/TeleBox`）。自用或改写插件优先放在 `src/plugin/` 随主仓库更新；通用社区插件仍可通过 `.tpm` 从官方源安装到 `plugins/`。

## 1. 命令回执模型（删原消息 + 缓冲发送）

由 Telegram 派发指令时，[commandResponse.ts](src/utils/commandResponse.ts) 会先删除原指令消息，并将 `cmdHandlers` 内的 `msg.edit()` 缓冲到内存；处理器 `return` 后，系统才会单次 `sendMessage` 发出最后一次结果。

编写或修改插件必须遵守以下约束：

1. **等全部异步完成后再返回**：`flush()` 只在 `cmdHandler` 返回时执行一次。严禁在未 `await` 的后台任务、`setTimeout` 或 `.then()` 里调用 `msg.edit()`。
2. **需要实时进度或流式输出时，先发真实消息**：缓冲期内多次 `msg.edit()` 只会发出最后一条。流式/长进度场景应先 `await msg.respond({ message: "..." })` 拿到真实消息对象，后续编辑该返回消息（或 `msg.client.editMessage` 编辑该真实 `id`）。
3. **禁止复用已删除的原指令 `msg.id`**：不要手写 `replyTo: msg.id`，也不要把原 `msg.id` 持久化用于重启后 `editMessage`。追发回复请用 `await msg.reply(...)`；跨重启/重载场景必须参考 [reload.ts](src/plugin/reload.ts) 和 [switch.ts](src/plugin/switch.ts)，通过 `hasBufferedCommandResponse(msg)` 保存 `commandReplyTarget(msg)` 与 `snapshotInputPeer(msg)`。
4. **发文件后清理缓冲状态**：调用 `sendFile` 前若做过状态 `msg.edit()`，发完文件后显式调用 `await msg.delete()`，避免额外再发一条状态文本。
5. **长耗时 / 外部请求指令接入 `.stop`**：在插件类声明 `commandTasks = { cmd: { timeoutMs?: number } }`，向网络请求、子进程和轮询传入 `getCommandSignal()`，并在重试和落盘前检查 `signal.aborted`。收到 `AbortError` / `CommandInterrupted` 后不要再往原对话额外发成功消息。
6. **兼容 teleproto 1.234+**：`Api.Message` 已直接继承 `CustomMessage`，不要调用已移除的 `installMessageBehaviour()`。

## 2. 验证命令

- 运行回执与取消测试：`npm test`（`node --import tsx --test scripts/command-response.test.ts`）
- 检查插件规范：`npm run check:plugin`（严格模式加 `-- --strict`）
- 检查核心源码类型：`npx tsc --noEmit`（注意 `plugins/` 下第三方插件的既有类型问题）
