import { AsyncLocalStorage } from "node:async_hooks";

export interface CommandTaskPolicy {
  timeoutMs?: number;
}

export class CommandInterrupted extends Error {
  constructor(readonly kind: "stop" | "timeout", timeoutMs?: number) {
    super(kind === "stop" ? "指令已取消" : `指令执行超时（${Math.ceil((timeoutMs ?? 0) / 1000)} 秒）`);
    this.name = "CommandInterrupted";
  }
}

const scope = new AsyncLocalStorage<AbortSignal>();
const active = new Set<{ controller?: AbortController }>();

export function getCommandSignal(): AbortSignal | undefined {
  return scope.getStore();
}

export async function runCommandTask<T>(policy: CommandTaskPolicy | undefined, work: () => Promise<T>): Promise<T> {
  const controller = policy ? new AbortController() : undefined;
  const record = { controller };
  active.add(record);
  if (!controller) {
    try {
      return await work();
    } finally {
      active.delete(record);
    }
  }

  const { signal } = controller;
  let onAbort!: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  const timeoutMs = policy?.timeoutMs;
  const deadline = timeoutMs ? setTimeout(() => controller.abort(new CommandInterrupted("timeout", timeoutMs)), timeoutMs) : undefined;
  const finished = scope.run(signal, async () => work()).finally(() => {
    clearTimeout(deadline);
    signal.removeEventListener("abort", onAbort);
    active.delete(record);
  });
  // Return promptly on cancellation, but track the work until its cleanup settles.
  return Promise.race([finished, interrupted]);
}

export function stopCommandTasks() {
  const result = { requested: 0, stopping: 0, notCancellable: 0 };
  for (const { controller } of active) {
    if (!controller) result.notCancellable++;
    else if (controller.signal.aborted) result.stopping++;
    else {
      controller.abort(new CommandInterrupted("stop"));
      result.requested++;
    }
  }
  return result;
}
