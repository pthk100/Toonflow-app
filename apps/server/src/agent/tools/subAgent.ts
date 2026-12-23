import { z } from "zod";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { CanvasContext } from "@mymypanda/tools-scaffold/runtime";
import { teamNameSchema } from "@mymypanda/teams-scaffold/runtime";
import { addUsage, emptyUsage, type SubAgentModel, type SubAgentResult } from "@/agent/runtime/subAgent";
import { createTeamRunner } from "@/agent/teams";
import { runRemoteTeam } from "@/agent/teams/remote";
import { listTeams, getRemoteTeam } from "@/utils/teams";
import { toolErrorMessage } from "@/lib/responseFormat";

const parameters = z.strictObject({
  tasks: z.array(z.strictObject({
    name: z.string().trim().min(1).max(80).describe("Name of this task"),
    task: z.string().trim().min(1).max(24000).describe("The complete task, necessary context, relative paths, granted authorization, and expected deliverables; the main conversation history is not inherited"),
    team: teamNameSchema.optional().describe("Name of an installed team or remote A2A connection; omit to create a temporary sub-Agent"),
    taskId: z.string().min(1).max(512).optional().describe("Pass back unchanged to continue a remote A2A task that is waiting for input"),
    contextId: z.string().min(1).max(512).optional().describe("Pass back unchanged to continue a remote A2A session"),
  })).min(1),
});

export async function createSubAgentTool({ cwd, tools, canvas, runTask, ...modelOptions }: SubAgentModel & {
  cwd: string; tools: ToolDefinition[]; canvas?: CanvasContext;
  runTask: (name: string, task: string, signal?: AbortSignal, onProgress?: (text: string) => void) => Promise<{ result: SubAgentResult; usage: ReturnType<typeof emptyUsage> }>;
}): Promise<ToolDefinition> {
  if (tools.some(tool => tool.name === "subAgent")) throw new Error("The tool name subAgent is already taken by the built-in subtask tool");
  const teams = (await listTeams()).filter(team => team.enabled && !team.loadError);
  const subAgentTool: ToolDefinition = {
    name: "subAgent", label: "Subtasks and teams",
    description: `并行执行委派任务。省略 team 创建可继续对话的子 Agent，继承宿主工具，包括提问、继续委派、report 上报以及 listAgents/sendAgentMessage 队友通讯；返回 file 可用于后续联系。指定 team 调用已安装团队或外部 A2A。宿主工具：${[...tools.map(tool => tool.name), "subAgent"].join("、")}。团队目录：${JSON.stringify(teams.map(({ name, description, kind }) => ({ name, description, kind })))}。本地团队按清单分工。任务数量、并发数、执行轮次和总时长不设固定上限，可由用户停止。`,
    promptSnippet: "Use subAgent to delegate independent work as needed, or specify an installed team to invoke a dedicated team.",
    promptGuidelines: [
      "Complete simple tasks directly; when delegating, provide the necessary context and real authorization. Parallel tasks must not modify the same file or canvas; when information needs to be exchanged, sub-Agents coordinate directly with listAgents and sendAgentMessage, and act only after receiving the results they depend on.",
      "Delegation does not expand permissions or authorization to spend compute. Remote teams receive the task text, so send only what is needed to complete the task and approved for sharing; they cannot access local tools or files that were not sent.",
      "Verify the result and status; inputRequired means the task is waiting for input, so confirm with the user and continue that remote team with the original taskId/contextId. Errors, cancellation, and reaching limits do not count as completion; do not automatically retry tasks that may already have had side effects.",
    ],
    parameters: z.toJSONSchema(parameters, { io: "input", target: "draft-07" }),
    executionMode: "sequential",
    async execute(_id, params, signal, onUpdate) {
      signal?.throwIfAborted();
      const { tasks } = parameters.parse(params);
      const results: SubAgentResult[] = tasks.map(task => ({ name: task.name, status: "running", result: "准备执行" }));
      const usage = emptyUsage();
      const content = () => [{ type: "text" as const, text: JSON.stringify({ tasks: results }) }];
      const update = () => { if (!signal?.aborted) onUpdate?.({ content: content(), details: {} }); };
      update();
      await Promise.all(tasks.map(async (task, index) => {
        const onProgress = (text: string) => { results[index]!.result = text; update(); };
        try {
          const remote = task.team && getRemoteTeam(task.team);
          if ((task.taskId || task.contextId) && !remote) throw new Error("Only remote A2A teams support taskId/contextId");
          const output = remote
            ? await runRemoteTeam({ ...task, name: task.team!, signal, onProgress })
            : task.team
              ? await (await createTeamRunner({ ...modelOptions, cwd, tools: inheritedTools, canvas, name: task.team })).run(task.task, signal, onProgress)
              : await runTask(task.name, task.task, signal, onProgress);
          results[index] = { ...output.result, name: task.name };
          addUsage(usage, output.usage);
        } catch (error) {
          results[index] = { name: task.name, status: signal?.aborted ? "cancelled" : "error", result: toolErrorMessage(error, cwd) };
        }
        update();
      }));
      return { content: content(), details: {}, usage };
    },
  };
  const inheritedTools = [...tools, subAgentTool];
  return subAgentTool;
}
