import { Plugin } from "@utils/pluginBase";
import { getPrefixes } from "@utils/pluginManager";
import { stopCommandTasks } from "@utils/commandTasks";
import type { Api } from "teleproto";

class StopPlugin extends Plugin {
  description = `${getPrefixes()[0]}stop — 停止所有聊天中正在执行且支持取消的指令，不中断维护操作。`;

  cmdHandlers = {
    stop: async (msg: Api.Message) => {
      const { requested, stopping, notCancellable } = stopCommandTasks();
      const text: string[] = [];
      if (requested) text.push(`🛑 已向 ${requested} 个任务发出停止请求。`);
      if (stopping) text.push(`${stopping} 个任务已经在停止中。`);
      if (notCancellable) text.push(`${notCancellable} 个任务不支持安全取消，未中断。`);
      await msg.edit({ text: text.join("\n") || "没有正在执行的指令。", parseMode: false });
    },
  };
}

export default new StopPlugin();
