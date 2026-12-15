/**
 * Guards the operator reply-language rule without spending a model call.
 *
 * buildSystemPrompt must ALWAYS end with operatorLanguageDirective — including when a custom
 * systemPrompt (settings.agentSystemPrompt) replaces the Chinese built-in prompt — because the
 * English rule used to live only in the global AGENTS.md append, which this path drops.
 *
 * Run from the repo root:  bun apps/server/scripts/check-prompt-language.ts
 * Exit 0 = rule present and last; 1 = regression (someone reordered or dropped it).
 */
import { buildSystemPrompt, operatorLanguageDirective } from "@/agent/runtime/prompt";

const cases = [
  { name: "default prompt, no tools", systemPrompt: undefined, tools: [] as never[] },
  { name: "custom systemPrompt (settings.agentSystemPrompt)", systemPrompt: "You are a helpful assistant.", tools: [] as never[] },
  {
    name: "default prompt with a tool",
    systemPrompt: undefined,
    tools: [{ name: "read", description: "Read a file from the workspace.", promptSnippet: "读取文件" }] as never[],
  },
];

let failed = 0;
for (const testCase of cases) {
  const prompt = buildSystemPrompt({ systemPrompt: testCase.systemPrompt, tools: testCase.tools, platform: "macos" });
  const endsWithRule = prompt.endsWith(operatorLanguageDirective);
  const ruleCount = prompt.split("Reply in English").length - 1;
  const tail = prompt.slice(-900);
  const tailCarriesRule = tail.includes("Reply in English") && tail.includes("source material, not the reply language");
  const ok = endsWithRule && ruleCount === 1 && tailCarriesRule;
  if (!ok) failed += 1;
  console.log(
    `${ok ? "PASS" : "FAIL"} ${testCase.name}: ${Buffer.byteLength(prompt)} bytes, rule x${ruleCount}, endsWithRule=${endsWithRule}, inFinal900=${tailCarriesRule}`,
  );
}

if (failed) console.error(`\n${failed}/${cases.length} cases lost the reply-language rule.`);
process.exit(failed ? 1 : 0);
