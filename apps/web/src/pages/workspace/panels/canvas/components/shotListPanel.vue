<template>
  <panel class="shotListPanel" position="bottom-left">
    <el-card class="shotList" shadow="never" :bodyStyle="{ padding: '6px 8px' }">
      <div class="shotListHeader">
        <span class="shotListTitle">{{ translate("Shots") }}</span>
        <span class="shotListCount">{{ shots.length }}</span>
      </div>
      <div v-for="(row, index) in draft" :key="row.id ?? `new-${index}`" class="shotRow">
        <span class="shotOrdinal">{{ row.ordinal }}</span>
        <el-input-number
          v-model="row.durationS"
          class="shotDuration"
          size="small"
          :min="0.1"
          :max="30"
          :step="0.5"
          :controls="false"
          :disabled="busy"
          :aria-label="translate('Shot seconds')"
          @change="emitChange" />
        <el-input
          v-model="row.narration"
          class="shotNarration"
          size="small"
          :disabled="busy"
          :placeholder="translate('Shot narration')"
          :aria-label="translate('Shot narration')"
          @change="emitChange" />
        <el-button class="shotRemove" text size="small" :disabled="busy" :aria-label="translate('Remove shot')" @click="removeShot(index)">×</el-button>
      </div>
      <div class="shotAdd">
        <el-input v-model="newSceneId" class="shotScene" size="small" :disabled="busy" :placeholder="translate('Scene id')" :aria-label="translate('Scene id')" />
        <el-button class="shotAddButton" size="small" :disabled="busy || !canAdd" @click="addShot">{{ translate("Add shot") }}</el-button>
      </div>
      <div v-if="error" class="shotListError" role="alert">{{ error }}</div>
    </el-card>
  </panel>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { Panel } from "@vue-flow/core";
import { translate } from "@mymypanda/i18n/vue";
import type { CanvasShotInput, CanvasShotRow } from "@/lib/aicsCanvas";

// The shot list is the control plane's rows (passed in from the panel after a rows read). The
// component never reads the canvas document: it only proposes an edited list and emits it so the
// panel can reconcile it through syncCanvasShots.
const props = defineProps<{
  shots: CanvasShotRow[];
  busy?: boolean;
  error?: string;
}>();
const emit = defineEmits<{ (event: "change", shots: CanvasShotInput[]): void }>();

type ShotDraft = { id?: string; sceneId: string; ordinal: number; durationS: number; prompt: Record<string, unknown>; narration: string };
const draft = ref<ShotDraft[]>([]);
const newSceneId = ref("");
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

watch(
  () => props.shots,
  (rows) => {
    draft.value = rows.map((row) => ({
      id: row.id,
      sceneId: row.sceneId,
      ordinal: row.ordinal,
      durationS: row.durationS,
      prompt: { ...(row.prompt ?? {}) },
      narration: row.narration ?? "",
    }));
  },
  { immediate: true },
);

const canAdd = computed(() => uuidPattern.test(newSceneId.value.trim().toLowerCase()));

function toInput(rows: ShotDraft[]): CanvasShotInput[] {
  return rows.map((row) => ({
    ...(row.id ? { id: row.id } : {}),
    sceneId: row.sceneId,
    ordinal: row.ordinal,
    durationS: row.durationS,
    prompt: row.prompt,
    narration: row.narration,
  }));
}

function emitChange() {
  emit("change", toInput(draft.value));
}

function addShot() {
  if (!canAdd.value || props.busy) return;
  const sceneId = newSceneId.value.trim().toLowerCase();
  const nextOrdinal = draft.value.filter((row) => row.sceneId === sceneId).reduce((max, row) => Math.max(max, row.ordinal), 0) + 1;
  draft.value = [...draft.value, { sceneId, ordinal: nextOrdinal, durationS: 5, prompt: {}, narration: "" }];
  emitChange();
}

function removeShot(index: number) {
  if (props.busy) return;
  draft.value = draft.value.filter((_row, position) => position !== index);
  emitChange();
}
</script>

<style scoped lang="scss">
.shotListPanel {
  .shotList {
    width: 320px;
    max-height: 40vh;
    overflow: auto;
  }

  .shotListHeader {
    display: flex;
    justify-content: space-between;
    font-size: 12px;
    margin-bottom: 4px;
  }

  .shotRow {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 4px;
  }

  .shotOrdinal {
    width: 20px;
    text-align: right;
    font-size: 12px;
  }

  .shotDuration {
    width: 72px;
  }

  .shotNarration {
    flex: 1;
  }

  .shotAdd {
    display: flex;
    gap: 6px;
    margin-top: 4px;
  }

  .shotListError {
    color: var(--el-color-danger);
    font-size: 12px;
    margin-top: 4px;
  }
}
</style>
