import { z } from "zod";
import type { SessionManager, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { QuestionContext } from "@mymypanda/tools-scaffold/runtime";
import type { AgentPlan } from "@/agent/runtime/types";
import { translateMessage } from "@/lib/i18n";

export const planInstructions = "Plan mode is on. First understand what the user wants; you may read materials, inspect the canvas, and ask questions. In this phase only explore and design: do not modify the workspace, canvas, assets, or settings, do not start generation, and do not delegate those operations. When the plan is complete, call exit_plan_mode separately and submit the plan as Markdown for the user to review. Execute only after the user approves; if the user asks to continue planning, revise the plan based on the feedback.";

export function readAgentPlan(history: SessionManager): AgentPlan {
  const entry = history.getBranch().findLast(item => item.type === "custom" && item.customType === "mymypandaPlanMode");
  return { active: entry?.type === "custom" && entry.data === true };
}

export function setAgentPlan(history: SessionManager, active: boolean): AgentPlan {
  if (readAgentPlan(history).active !== active) history.appendCustomEntry("mymypandaPlanMode", active);
  return { active };
}

const parameters = z.strictObject({ plan: z.string().trim().min(1).max(64000).regex(/^#\s+\S/, "计划须以 Markdown 一级标题开头") });

export function createPlanTool(history: SessionManager, question: QuestionContext | undefined, publish: (plan: AgentPlan) => void): ToolDefinition {
  return {
    name: "exit_plan_mode", label: "提交计划",
    description: "仅在计划模式中使用。用 Markdown 一级标题开头提交完整计划，等待用户批准；用户要求继续规划时按反馈修订后重新提交。",
    parameters: z.toJSONSchema(parameters, { io: "input", target: "draft-07" }),
    executionMode: "sequential",
    async execute(toolCallId, params, signal) {
      if (!readAgentPlan(history).active) throw new Error("当前对话未开启计划模式");
      if (!question) throw new Error("当前对话无法展示计划评审");
      const { plan } = parameters.parse(params);
      signal?.throwIfAborted();
      const answer = await question.ask(toolCallId, {
        title: translateMessage("计划评审"), question: plan,
        fields: [
          { field: "decision", title: translateMessage("评审结果"), type: "radio", options: ["approve", "reject"], required: true },
          { field: "feedback", title: translateMessage("反馈"), type: "textarea" },
        ],
      }, signal);
      signal?.throwIfAborted();
      if (answer.values?.decision !== "approve") {
        const feedback = answer.values?.feedback;
        throw new Error(typeof feedback === "string" && feedback ? `The user asked to continue planning. Feedback: ${feedback}` : "该计划尚未获批，请修订计划后重新提交。");
      }
      publish(setAgentPlan(history, false));
      return { content: [{ type: "text", text: "用户已批准此计划，计划模式已关闭。请开始执行获批的计划。" }], details: { approved: true } };
    },
  };
}
