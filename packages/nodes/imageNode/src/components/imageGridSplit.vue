<template>
  <el-popover
    v-if="trigger"
    v-model:visible="visible"
    virtualTriggering
    :virtualRef="trigger"
    placement="bottom-start"
    :width="340"
    :persistent="false"
    :showArrow="false"
    :disabled="disabled || !src"
    :popperStyle="{ maxWidth: 'calc(100vw - 24px)', padding: '16px', borderRadius: '12px' }">
    <div class="gridSplitPanel nodrag nopan nowheel" @pointerdown.stop @mousedown.stop @dblclick.stop @keydown.stop @keydown.esc.prevent="visible = false; trigger?.focus()">
      <div class="panelHeader">
        <strong>分格切图</strong>
        <span>保留原图</span>
      </div>
      <div class="gridPresets" aria-label="常用宫格">
        <button
          v-for="size in [2, 3, 4, 5]"
          :key="size"
          type="button"
          class="presetButton"
          :class="{ active: rows === size && columns === size }"
          :aria-pressed="rows === size && columns === size"
          :disabled="splitting"
          @click="rows = columns = size">
          <span class="presetIcon" :style="{ gridTemplateColumns: `repeat(${size}, 1fr)` }" aria-hidden="true">
            <i v-for="cell in size * size" :key="cell" />
          </span>
          <span>{{ size * size }} 宫格</span>
          <small>{{ size }} × {{ size }}</small>
        </button>
      </div>
      <div class="customGrid">
        <label><span>行数</span><el-input-number v-model="rows" :min="1" :max="10" :precision="0" :disabled="splitting" controlsPosition="right" aria-label="切分行数" /></label>
        <span class="gridMultiply">×</span>
        <label><span>列数</span><el-input-number v-model="columns" :min="1" :max="10" :precision="0" :disabled="splitting" controlsPosition="right" aria-label="切分列数" /></label>
      </div>
      <div v-if="visible" class="previewArea">
        <div class="previewImage">
          <img :src="src" alt="分格切图预览" @load="readSize" @error="imageSize = { width: 0, height: 0 }" />
          <div v-if="validGrid" class="previewGrid" :style="{ gridTemplateColumns: `repeat(${columns}, 1fr)`, gridTemplateRows: `repeat(${rows}, 1fr)` }" aria-hidden="true">
            <span v-for="cell in rows * columns" :key="cell"><small>{{ cell }}</small></span>
          </div>
        </div>
      </div>
      <div class="splitSummary" aria-live="polite">
        <span>{{ validGrid ? `共 ${rows * columns} 张图片` : '请设置有效行列数' }}</span>
        <span>从左到右，逐行切分</span>
      </div>
      <el-button class="splitButton" type="primary" :loading="splitting" :disabled="!canSplit || disabled" @click="splitImage">
        {{ splitting ? `正在切分 ${completed} / ${rows * columns}` : '切分为图片节点' }}
      </el-button>
    </div>
  </el-popover>
</template>

<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useNode, useVueFlow } from "@vue-flow/core";
import { ElButton, ElInputNumber, ElMessage, ElPopover } from "element-plus";
import { useNodeFiles } from "@mymypanda/nodes-scaffold/runtime";
import { showNodeError } from "@mymypanda/node-shared/showNodeError";
import { splitImageGrid } from "../imageGridSplitRun";

const props = defineProps<{ src: string; disabled?: boolean; active: boolean }>();
const { node } = useNode();
const { addNodes, findNode, getNodes, getSelectedNodes, nodeTypes, onNodeDragStart, onSelectionStart, onMoveStart } = useVueFlow();
const files = useNodeFiles();
const getCanvas = inject<(() => { id: string } | undefined) | undefined>("canvas", undefined);
const batchHistory = inject<(action: () => Promise<void>) => Promise<void>>("batchCanvasHistory", action => action());
const visible = ref(false);
const trigger = ref<HTMLElement>();
const rows = ref(3);
const columns = ref(3);
const splitting = ref(false);
const completed = ref(0);
const imageSize = ref({ width: 0, height: 0 });
// ACT: 每轴最多 10 格（100 张），逐张编码上传以控制内存；更大批量需加入分批任务后再放开。
const validGrid = computed(() => [rows.value, columns.value].every(value => Number.isInteger(value) && value >= 1 && value <= 10));
const canSplit = computed(() => validGrid.value && rows.value * columns.value > 1 && imageSize.value.width >= columns.value && imageSize.value.height >= rows.value);
let splitController: AbortController | undefined;

watch(() => props.src, () => {
  splitController?.abort();
  imageSize.value = { width: 0, height: 0 };
}, { flush: "sync" });
watch(() => props.disabled, disabled => {
  if (disabled) { splitController?.abort(); visible.value = false; }
}, { flush: "sync" });
watch(() => props.active, active => { if (!active) visible.value = false; });
watch(() => getSelectedNodes.value.length, count => { if (count !== 1) visible.value = false; });
watch(() => getCanvas?.()?.id, () => { splitController?.abort(); visible.value = false; }, { flush: "sync" });
onNodeDragStart(() => { visible.value = false; });
onSelectionStart(() => { visible.value = false; });
onMoveStart(() => { visible.value = false; });
onBeforeUnmount(() => splitController?.abort());

// 弹层到第一次打开时才创建：每个图片节点都带着它，几百个节点同屏时不必先各建一个。
async function open(event: MouseEvent) {
  if (props.disabled || !props.src) return;
  trigger.value = event.currentTarget as HTMLElement;
  await nextTick();
  visible.value = !visible.value;
}

defineExpose({ open, splitting });

function readSize(event: Event) {
  const image = event.currentTarget as HTMLImageElement;
  imageSize.value = { width: image.naturalWidth, height: image.naturalHeight };
}

async function splitImage() {
  if (splitting.value || props.disabled || !canSplit.value) return;
  if (!nodeTypes?.value?.["remote-imageNode"]) return void ElMessage.error("请先启用图片节点插件");
  splitting.value = true;
  completed.value = 0;
  const controller = splitController = new AbortController();
  try {
    const result = await splitImageGrid({
      src: props.src, node, files, addNodes, findNode, getNodes, nodeTypes, batchHistory,
      signal: controller.signal,
      onProgress: count => { completed.value = count; },
    }, rows.value, columns.value);
    visible.value = false;
    ElMessage.success(`已切分为 ${result.nodes.length} 个图片节点`);
  } catch (error) {
    if (!controller.signal.aborted) showNodeError(error, "宫格切分失败");
  } finally {
    splitting.value = false;
    splitController = undefined;
  }
}
</script>

<style scoped lang="scss">
.gridSplitPanel {
  color: var(--el-text-color-primary);

  .panelHeader {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 14px;

    span { color: var(--el-text-color-secondary); font-size: 12px; }
  }

  .gridPresets {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 8px;

    .presetButton {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 6px;
      padding: 10px 4px;
      border: 1px solid var(--el-border-color-light);
      border-radius: 8px;
      background: var(--el-fill-color-blank);
      color: var(--el-text-color-regular);
      font: inherit;
      font-size: 13px;
      cursor: pointer;

      &:hover, &.active { border-color: var(--el-color-primary); color: var(--el-color-primary); background: var(--el-color-primary-light-9); }
      &:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: 2px; }
      &:disabled { cursor: wait; opacity: 0.65; }

      .presetIcon {
        display: grid;
        gap: 2px;
        width: 26px;
        height: 26px;
        margin-bottom: 2px;

        i { border-radius: 1px; background: currentColor; opacity: 0.65; }
      }

      small { font-size: 11px; opacity: 0.7; }
    }
  }

  .customGrid {
    display: flex;
    align-items: flex-end;
    gap: 10px;
    margin: 14px 0;

    label {
      display: flex;
      flex: 1;
      flex-direction: column;
      gap: 6px;
      min-width: 0;
      font-size: 12px;
      color: var(--el-text-color-regular);

      .el-input-number { width: 100%; }
    }

    .gridMultiply { line-height: 32px; color: var(--el-text-color-secondary); }
  }

  .previewArea {
    display: grid;
    place-items: center;
    height: 156px;
    padding: 8px;
    border-radius: 8px;
    background: var(--el-fill-color-light);
    overflow: hidden;

    .previewImage {
      position: relative;
      max-width: 100%;

      img { display: block; max-width: 100%; max-height: 140px; }

      .previewGrid {
        position: absolute;
        inset: 0;
        display: grid;
        overflow: hidden;
        outline: 1px solid rgba(255, 255, 255, 0.8);

        > span {
          min-width: 0;
          min-height: 0;
          overflow: hidden;
          outline: 1px solid rgba(255, 255, 255, 0.8);

          small { display: inline-block; padding: 0 3px; background: rgba(0, 0, 0, 0.45); color: #fff; font-size: 10px; line-height: 14px; }
        }
      }
    }
  }

  .splitSummary {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    margin: 10px 0 14px;
    font-size: 12px;

    span:last-child { color: var(--el-text-color-secondary); }
  }

  .splitButton { width: 100%; }
}
</style>
