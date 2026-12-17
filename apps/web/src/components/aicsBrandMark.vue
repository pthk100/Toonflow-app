<template>
  <div v-if="aicsBrand.loaded && aicsBrand.logo" class="aicsBrand" data-aics-brand :title="aicsBrand.title">
    <img v-if="aicsBrand.logo.kind === 'image'" class="aicsBrandImage" :src="aicsBrand.logo.src" :alt="aicsBrand.title" />
    <span v-else class="aicsBrandText" data-aics-brand-text>{{ aicsBrand.logo.text }}</span>
  </div>
</template>

<script setup lang="ts">
// The platform's brand mark in the app shell: the logo text (or platform name) comes from
// GET /v1/platform (B1). Nothing renders until the boot read has answered, so standalone mode
// keeps its own chrome. There is no hard-coded brand string here.
import { aicsBrand } from "@/lib/aicsPlatform";
</script>

<style scoped lang="scss">
.aicsBrand {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  max-width: 160px;
  padding: 0 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink, var(--el-text-color-primary));

  .aicsBrandText {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .aicsBrandImage {
    max-height: 20px;
    max-width: 140px;
    object-fit: contain;
  }
}
</style>
