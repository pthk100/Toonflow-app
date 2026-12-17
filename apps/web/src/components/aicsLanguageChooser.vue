<template>
  <nav class="aicsLang" :aria-label="translate('Language')" data-aics-lang-chooser>
    <button
      v-for="item in options"
      :key="item.code"
      type="button"
      class="aicsLangOption"
      :class="{ active: locale === item.code }"
      :data-aics-lang="item.code"
      :aria-current="locale === item.code ? 'true' : undefined"
      :title="item.label"
      @click="choose(item.code)">
      {{ item.label }}
    </button>
  </nav>
</template>

<script setup lang="ts">
// The visible th/en chooser on the canvas — the same pill control as the API-served /workspaces
// page (B1). A click writes the aics_lang cookie (read on the next boot) and switches the fork's
// i18n package in place, so the canvas surface re-renders in Thai without a reload.
import { computed } from "vue";
import { locale, translate } from "@mymypanda/i18n/vue";
import { chooseCanvasLocale } from "@/lib/aicsPlatform";
import type { CanvasLocale } from "../../../../aics/canvas-i18n.ts";

const options: ReadonlyArray<{ code: CanvasLocale; label: string }> = [
  { code: "en", label: "English" },
  { code: "th", label: "ไทย" },
];
const active = computed<CanvasLocale>(() => (locale.value === "th" ? "th" : "en"));

function choose(code: CanvasLocale) {
  if (code === active.value) return;
  chooseCanvasLocale(code);
}
</script>

<style scoped lang="scss">
.aicsLang {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;

  .aicsLangOption {
    color: var(--dim, var(--el-text-color-secondary));
    background: transparent;
    text-decoration: none;
    padding: 2px 8px;
    border: 1px solid var(--line, var(--el-border-color));
    border-radius: 99px;
    font: inherit;
    line-height: 16px;
    cursor: pointer;

    &[aria-current="true"] {
      color: var(--ink, var(--el-text-color-primary));
      border-color: var(--accent, var(--el-color-primary));
    }
  }
}
</style>
