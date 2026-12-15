import { z } from "zod";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { reportToParent } from "@/agent/runtime/sessions";
import type { AgentEvent } from "@/agent/runtime/types";

export function createReportTool(cwd: string, parentFile: string, file: string, name: string, send: (event: AgentEvent) => void): ToolDefinition {
  const parameters = z.strictObject({ content: z.string().trim().min(1).max(16000).describe("The conclusion, progress, or coordination issue to report to the parent Agent") });
  return {
    name: "report", label: "Report to parent Agent",
    description: "Submit important progress or the final conclusion of the current subtask to the parent Agent. The report enters the context of the parent Agent; it does not replace the current direct conversation with the user and does not automatically start an idle parent Agent.",
    promptGuidelines: ["When you finish the delegated task or find an issue that needs the parent Agent to coordinate, use report to submit the actual conclusions, changes, verification results, and unfinished items."],
    parameters: z.toJSONSchema(parameters), executionMode: "sequential",
    async execute(_id, params, signal) {
      signal?.throwIfAborted();
      const { content } = parameters.parse(params);
      const id = await reportToParent(cwd, parentFile, file, name, content);
      send({ type: "report", id, parentFile, file, name, content });
      return { content: [{ type: "text", text: "Reported to parent Agent" }], details: { id } };
    },
  };
}
