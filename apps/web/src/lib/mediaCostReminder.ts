import { onScopeDispose, provide, shallowRef } from "vue";
import { t, translate } from "@mymypanda/i18n/vue";
import { getQuoteTotal } from "@mymypanda/providers";
import { isAicsMediaRequest, type NodeMediaPrice } from "@mymypanda/nodes-scaffold/nodeAi";
import type { ConfirmMediaCost } from "@mymypanda/node-shared/useNodeGeneration";
import { setStudioApproval } from "@mymypanda/node-shared/studioApprovals";
import { getMediaCostReminder, saveMediaCostReminder } from "@/stores/settings";

type Reminder = ReturnType<typeof getMediaCostReminder>;
type CostPrompt = {
  key: number;
  props: Parameters<ConfirmMediaCost>[0] & { estimatedPrice: string; credits?: number; reminderAmount: number; approvalRequired: boolean; saveAmount: (amount: number) => Promise<void> };
  setVisible: (visible: boolean) => void;
  confirm: (skipReminder: boolean) => void;
};

async function approveStudioQuote(quote: { quoteId: string; credits: number; confirmToken: string }): Promise<string> {
  const response = await fetch("/api/ai/aics/approve", {
    method: "POST",
    headers: { "content-type": "application/json", "x-mymypanda-workspace": "1" },
    body: JSON.stringify(quote),
  });
  const body = await response.json().catch(() => null) as { code?: number; data?: { id?: string }; message?: string } | null;
  if (!response.ok || body?.code !== 200 || typeof body.data?.id !== "string") {
    throw new Error(body?.message || `AICS Studio approval failed (HTTP ${response.status})`);
  }
  return body.data.id;
}

export function useMediaCostReminder() {
  const prompt = shallowRef<CostPrompt>();
  const lifetime = new AbortController();
  let sequence = 0;
  let queue = Promise.resolve();
  onScopeDispose(() => lifetime.abort());

  const reminderEnabled = (providerId: string) => getMediaCostReminder(providerId).remindersEnabled;
  provide("mediaCostReminderEnabled", reminderEnabled);

  const confirmMediaCost: ConfirmMediaCost = async (request, getQuote, nodeSignal) => {
    const signal = AbortSignal.any([nodeSignal, lifetime.signal]);
    if (signal.aborted) return false;
    // The studio has no unapproved path: every AICS render needs this dialog, even when general
    // cost reminders are disabled.
    const strictApproval = isAicsMediaRequest(request);
    if (!strictApproval && !reminderEnabled(request.providerId)) return true;
    let quote: NodeMediaPrice | null;
    try { quote = await getQuote(signal); }
    catch (cause) {
      if (signal.aborted) return false;
      if (strictApproval) throw cause instanceof Error ? cause : new Error(String(cause));
      const message = cause instanceof Error && cause.message
        ? t`费用预估失败，请重试（${cause.message}）` : translate("费用预估失败，请重试");
      throw new Error(message, { cause });
    }
    if (signal.aborted) return false;
    if (!quote) {
      if (strictApproval) throw new Error("AICS Studio did not return a price; rendering was not started");
      // 供应商明确返回无报价时允许继续。查询失败不能跳过提醒直接发单。
      return true;
    }
    if (strictApproval && !quote.studio?.quotes.length) {
      throw new Error("AICS Studio did not return an approval token; rendering was not started");
    }
    const estimatedPrice = quote.price;
    const total = quote.totalAmount ?? getQuoteTotal(estimatedPrice, quote.tips);
    if (total === undefined || !Number.isFinite(total)) {
      if (strictApproval) throw new Error("AICS Studio returned an unreadable price; rendering was not started");
      return true;
    }
    const studioQuotes = quote.studio?.quotes ?? [];
    const needsPrompt = (reminder: Reminder) => strictApproval || reminder.remindersEnabled && total > reminder.reminderAmount;
    if (!needsPrompt(getMediaCostReminder(request.providerId))) return true;

    const decision = Promise.withResolvers<boolean | null>();
    const result = Promise.withResolvers<boolean>();
    function cancel() {
      decision.resolve(null);
      result.resolve(false);
    }
    signal.addEventListener("abort", cancel, { once: true });

    async function ask() {
      if (signal.aborted) return false;
      // 前一个确认可能已保存同一供应商的新提醒值。
      const reminder = getMediaCostReminder(request.providerId);
      if (!needsPrompt(reminder)) return true;
      prompt.value = {
        key: ++sequence,
        props: {
          ...request, estimatedPrice, credits: quote?.credits, reminderAmount: reminder.reminderAmount, approvalRequired: strictApproval,
          saveAmount: amount => saveMediaCostReminder(request.providerId, { ...getMediaCostReminder(request.providerId), reminderAmount: amount }),
        },
        setVisible: visible => { if (!visible) decision.resolve(null); },
        confirm: decision.resolve,
      };
      const skipReminder = await decision.promise;
      prompt.value = undefined;
      if (skipReminder === null || signal.aborted) return false;
      if (strictApproval) {
        // Mint one approval per quoted render only after the human clicked through this dialog.
        // The studio consumes each token once; useNodeGeneration attaches the ids to the request.
        for (const quoteRef of studioQuotes) {
          setStudioApproval(quoteRef.quoteId, await approveStudioQuote(quoteRef));
        }
      } else if (skipReminder) {
        await saveMediaCostReminder(request.providerId, { ...getMediaCostReminder(request.providerId), remindersEnabled: false });
      }
      return !signal.aborted;
    }
    queue = queue.then(ask).then(result.resolve, result.reject).finally(() => signal.removeEventListener("abort", cancel));
    return result.promise;
  };
  provide("confirmMediaCost", confirmMediaCost);
  return prompt;
}
