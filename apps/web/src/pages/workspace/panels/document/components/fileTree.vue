<template>
  <aside class="fileTree" aria-label="Workspace files">
    <header class="treeHeader" :class="{ dropTarget: dropTargetKey === 'root' }" @dragover.stop="dragOver($event, rootItem)" @dragleave="dragLeave" @drop.stop="dropFiles($event, rootItem)">
      <!-- 画布与文档的切换按钮放在文件树顶部，文档页不再单独留一条顶栏。 -->
      <panelSwitcher />
      <span class="treeActions">
        <el-button text circle size="small" :disabled="!directory || creating || busy" aria-label="New file" title="Create a file in the current folder" @click="createEntry(false)">
          <icon-file-plus :size="15" aria-hidden="true" />
        </el-button>
        <el-button text circle size="small" :disabled="!directory || creating || busy" aria-label="New folder" title="Create a folder in the current folder" @click="createEntry(true)"><icon-folder-plus :size="15" /></el-button>
        <el-button text circle size="small" :disabled="!directory" aria-label="Refresh file tree" title="Refresh file tree" @click="refreshTree">
          <icon-refresh :size="15" aria-hidden="true" />
        </el-button>
      </span>
    </header>
    <div class="treeTools">
      <el-input v-model="searchTerm" size="small" clearable placeholder="Search files and nodes" aria-label="Search workspace files and nodes" :prefixIcon="IconSearch" />
      <el-button text circle size="small" :disabled="!directory" aria-label="Quick open" title="Quick open" @click="emit('quickOpen'); props.params?.params.quickOpen?.()"><icon-file-search :size="15" /></el-button>
      <el-button text circle size="small" :disabled="!directory" aria-label="Full-text search" title="Full-text search" @click="emit('search'); props.params?.params.search?.()"><icon-search :size="15" /></el-button>
      <el-button text circle size="small" :disabled="!activeSelection" aria-label="Reveal current tab" title="Reveal current tab" @click="locateCurrent"><icon-focus-2 :size="15" /></el-button>
      <el-button text circle size="small" :aria-pressed="multiple" aria-label="Select multiple files" title="Select multiple" @click="toggleMultiple"><icon-list-check :size="15" /></el-button>
    </div>
    <div v-if="multiple && checkedItems.length" class="batchActions">
      <span>{{ checkedItems.length }} selected</span>
      <el-button text size="small" :disabled="busy" @click="runChecked('copy')">Copy</el-button>
      <el-button text size="small" :disabled="busy" @click="runChecked('cut')">Cut</el-button>
      <el-button text size="small" :disabled="busy" @click="runChecked('delete')">Delete</el-button>
    </div>
    <el-alert v-if="loadError" class="loadError" :title="loadError" type="error" :closable="false" showIcon />
    <div ref="treeContent" v-loading="searching" class="treeContent" :class="{ dropTarget: dropTargetKey === 'root' }" role="tree" aria-label="Workspace file tree" :aria-multiselectable="multiple" :aria-busy="searching || loadingKeys.size > 0" :aria-activedescendant="activeRowId" tabindex="0" @contextmenu.prevent="openBackgroundMenu" @keydown="onTreeKeydown" @pointerdown="locatingKey = undefined" @wheel.passive="locatingKey = undefined" @touchstart.passive="locatingKey = undefined"
      @dragover.stop="dragOver($event, rootItem)" @dragleave="dragLeave" @drop.stop="dropFiles($event, rootItem)">
      <div v-if="directory && !treeRows.length && !loadingKeys.size && !searching" class="emptyTree">{{ searchTerm.trim() ? 'No matching files or nodes' : 'No files' }}</div>
      <div class="treeRows" :style="{ height: `${treeVirtualizer.getTotalSize()}px` }">
        <div v-for="{ row, data, index, start } in visibleRows" :id="`${treeId}-${index}`" :key="row.item.key" class="treeRow" :class="{ current: currentKey === row.item.key, focused: focusedItem?.key === row.item.key, dropTarget: dropTargetKey === row.item.key }" :data-key="row.item.key"
          :style="{ transform: `translateY(${start}px)`, height: `${rowHeight}px`, paddingLeft: `${(row.level - 1) * 16}px` }" role="treeitem" :aria-label="row.item.displayLabel || row.item.name" :aria-level="row.level" :aria-posinset="row.position" :aria-setsize="row.size"
          :aria-expanded="!row.item.isLeaf ? expandedSet.has(row.item.key) : undefined" :aria-selected="currentKey === row.item.key" :aria-checked="multiple && row.item.type !== 'node' ? checkedKeys.has(row.item.key) : undefined"
          :draggable="!busy && !creating && row.item.type !== 'node'"
          @dragstart.stop="startDrag($event, row.item)" @dragend.stop="clearDrag" @dragover.stop="dragOver($event, row.item)" @dragleave.stop="dragLeave" @drop.stop="dropFiles($event, row.item)"
          @click="clickRow(row.item)" @dblclick.stop="selectNode(row.item, false)" @contextmenu.stop.prevent="openMenu($event, row.item)">
          <span class="expandIcon" :class="{ expanded: expandedSet.has(row.item.key), loading: loadingKeys.has(row.item.key) }" aria-hidden="true" @click.stop="focusRow(row.item); toggleExpanded(row.item)">
            <icon-loader-2 v-if="loadingKeys.has(row.item.key)" :size="13" />
            <icon-chevron-right v-else-if="!row.item.isLeaf" :size="13" />
          </span>
          <el-checkbox v-if="multiple" :modelValue="checkedKeys.has(row.item.key)" :disabled="row.item.type === 'node'" :aria-label="`Select ${row.item.displayLabel || row.item.name}`" :tabindex="-1" @click.stop @change="toggleChecked(row.item)" />
          <span class="fileItem" :class="{ cutItem: isCut(data) }" :title="itemTitle(data)" @dblclick.stop="selectNode(data, false)">
            <icon-folder-open v-if="data.nodeType === 'canvasGroup' && expandedSet.has(data.key)" :size="16" aria-hidden="true" />
            <icon-folder v-else-if="data.nodeType === 'canvasGroup'" :size="16" aria-hidden="true" />
            <component v-else-if="data.nodeId" :is="getNodeIcon(data.nodeType) ?? IconBox" :size="16" aria-hidden="true" />
            <img v-else-if="itemIcon(data)" class="fileIcon" :src="itemIcon(data)" :draggable="false" alt="" />
            <icon-vector v-else-if="data.type === 'canvas'" :size="16" aria-hidden="true" />
            <icon-folder-open v-else-if="data.type === 'directory' && expandedSet.has(data.key)" :size="16" aria-hidden="true" />
            <icon-folder v-else-if="data.type === 'directory'" :size="16" aria-hidden="true" />
            <icon-file v-else :size="16" aria-hidden="true" />
            <span class="fileName">{{ data.displayLabel || data.name }}<small v-if="searchTerm.trim()">{{ data.path }}</small></span>
            <small v-if="data.displayLabel && data.nodeId" class="nodeId" :title="data.nodeId">({{ data.nodeId.slice(0, 8) }}{{ data.nodeId.length > 8 ? '…' : '' }})</small>
          </span>
          <button v-if="touchScreen" type="button" class="rowMore" tabindex="-1" aria-label="More actions" @click.stop="openMenu($event, row.item)" @dblclick.stop>
            <icon-dots :size="16" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
    <el-dropdown ref="menu" trigger="contextmenu" virtualTriggering :virtualRef="menuAnchor" placement="bottom-start" :showArrow="false" @command="command => handleCommand(command)">
      <template #dropdown>
        <el-dropdown-menu v-if="menuItem" class="fileActionMenu" :aria-label="menuItem.name">
          <el-dropdown-item v-if="menuItem.type === 'node'" command="focusNode" :disabled="busy">Focus on canvas</el-dropdown-item>
          <el-dropdown-item v-if="menuItem.type === 'file'" command="openWith" :disabled="busy">Open with…</el-dropdown-item>
          <template v-if="menuItem.type !== 'node'">
            <el-dropdown-item command="newFile" :disabled="busy">New file…</el-dropdown-item>
            <el-dropdown-item command="newFolder" :disabled="busy">New folder…</el-dropdown-item>
            <el-dropdown-item v-if="!isMobile && !isRemoteConnection" command="reveal" :disabled="busy">Reveal in file manager</el-dropdown-item>
            <el-dropdown-item command="copy" :disabled="busy || !menuItem.path" divided>Copy</el-dropdown-item>
            <el-dropdown-item command="cut" :disabled="busy || !menuItem.path">Cut</el-dropdown-item>
            <el-dropdown-item command="paste" :disabled="busy || !clipboard?.items.length">Paste</el-dropdown-item>
          </template>
          <el-dropdown-item command="copyPath" :divided="menuItem.type !== 'node'">{{ menuItem.type === 'node' ? "Copy canvas-relative path" : "Copy relative path" }}</el-dropdown-item>
          <el-dropdown-item command="copyAbsolutePath">{{ menuItem.type === 'node' ? "Copy canvas absolute path" : "Copy absolute path" }}</el-dropdown-item>
          <el-dropdown-item v-if="menuItem.type !== 'node' && menuItem.path" command="rename" :disabled="busy" divided>Rename</el-dropdown-item>
          <el-dropdown-item v-if="menuItem.path && menuItem.nodeType !== 'canvasGroup'" command="delete" :disabled="busy" :divided="menuItem.type === 'node'" class="deleteAction">Delete</el-dropdown-item>
        </el-dropdown-menu>
      </template>
    </el-dropdown>
  </aside>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowReactive, shallowRef, useId, watch, type ShallowRef } from "vue";
import axios from "axios";
import type { IDockviewPanelProps } from "dockview-vue";
import type { DropdownInstance } from "element-plus";
import { ElMessage, ElMessageBox } from "element-plus";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/vue-virtual";
import { IconBox, IconChevronRight, IconDots, IconFile, IconFilePlus, IconFileSearch, IconFocus2, IconFolder, IconFolderOpen, IconFolderPlus, IconVector, IconListCheck, IconLoader2, IconRefresh, IconSearch } from "@tabler/icons-vue";
import useWorkspaceFiles from "@/lib/workspaceFiles";
import { settingsStorage } from "@/stores/settings";
import { writeClipboardText } from "@/lib/clipboard";
import { isMobile, isRemoteConnection, touchScreen } from "@/lib/platform";
import { t, translate } from "@mymypanda/i18n/vue";
import { isCanvasFile } from "@/pages/workspace/canvasFile";
import { isCanvasDocument } from "@mymypanda/contracts/canvasDocument";
import { extensionCandidates, extensionIcon, listExtensions } from "../extensions";
import { getNodeIcon } from "../../canvas/loadNodeComponent";
import panelSwitcher from "@/pages/workspace/components/panelSwitcher.vue";
import type { DocumentNode, DocumentNodeOptions } from "../../canvas/canvasFiles";

type CanvasNodeSelection = { canvasPath: string; nodeId: string; label: string };
type FileSelection = { filePath: string; label: string };
export type TreeSelection = CanvasNodeSelection | FileSelection;
export type FileAction = "copy" | "rename" | "move" | "delete" | "reveal" | "create" | "mkdir" | "openWith";
export type FileTreeItem = {
  key: string;
  name: string;
  path: string;
  type: "file" | "directory" | "canvas" | "node";
  isLeaf?: boolean;
  nodeId?: string;
  nodeType?: string;
  parentKey?: string;
  displayLabel?: string;
  nodeLocations?: string[];
};
type TreeRow = { item: FileTreeItem; level: number; parentKey?: string; position: number; size: number };

const props = defineProps<{
  directory?: string;
  activeSelection?: TreeSelection;
  params?: IDockviewPanelProps<{
    directory: string;
    revision?: number;
    selection: ShallowRef<TreeSelection | undefined>;
    open: (selection: TreeSelection, preview?: boolean) => void;
    quickOpen?: () => void;
    search?: () => void;
    readNodes: (directory: string, options?: DocumentNodeOptions) => Promise<DocumentNode[]>;
    focusNode: (directory: string, canvasPath: string, nodeId: string) => Promise<void>;
    executeFileAction: (action: FileAction, item: FileTreeItem, target?: string) => Promise<void>;
  }>;
}>();
const emit = defineEmits<{ selectNode: [selection: TreeSelection]; open: [selection: TreeSelection, preview?: boolean]; quickOpen: []; search: [] }>();
const directory = computed(() => props.directory ?? props.params?.params.directory);
const activeSelection = computed(() => props.activeSelection ?? props.params?.params.selection.value);
const treeContent = ref<HTMLDivElement>();
const treeId = useId();
const treeVersion = ref(0);
const loadError = ref("");
const childrenByKey = shallowReactive(new Map<string, FileTreeItem[]>());
const loadingKeys = shallowReactive(new Set<string>());
const pendingLoads = new Map<string, Promise<void>>();
const currentKey = ref<string>();
const menu = ref<DropdownInstance>();
const menuAnchor = shallowRef({ getBoundingClientRect: () => new DOMRect() });
const menuItem = shallowRef<FileTreeItem>();
const focusedItem = shallowRef<FileTreeItem>();
const clipboard = shallowRef<{ directory: string; items: FileTreeItem[]; cut: boolean }>();
const dragged = shallowRef<typeof clipboard.value>();
const draggedKey = ref<string>();
const dropTargetKey = ref<string>();
const treeDragType = "application/x-mymypanda-file-tree";
let expandTimer: ReturnType<typeof setTimeout> | undefined;
const multiple = ref(false);
const checkedItems = shallowRef<FileTreeItem[]>([]);
const expandedKeys = ref<string[]>([]);
const searchTerm = ref("");
const searchResults = shallowRef<FileTreeItem[]>([]);
const searching = ref(false);
let searchRevision = 0;
let locatingKey: string | undefined;
const assetNodes = new Map<AbortSignal, Promise<Map<string, DocumentNode[]>>>();
let treeController = new AbortController();
const busy = ref(false);
const rootItem = computed<FileTreeItem>(() => ({ key: "root", name: directory.value?.split(/[\\/]/).filter(Boolean).at(-1) ?? translate("Workspace"), path: "", type: "directory" }));
const expandedSet = computed(() => new Set(expandedKeys.value));
const checkedKeys = computed(() => new Set(checkedItems.value.map(item => item.key)));
const treeRows = computed<TreeRow[]>(() => {
  if (searchTerm.value.trim()) return searchResults.value.map((item, index, items) => ({ item, level: 1, position: index + 1, size: items.length }));
  const rows: TreeRow[] = [];
  const append = (items: FileTreeItem[], level: number, parentKey?: string) => {
    items.forEach((item, index) => {
      rows.push({ item, level, parentKey, position: index + 1, size: items.length });
      if (expandedSet.value.has(item.key)) append(childrenByKey.get(item.key) ?? [], level + 1, item.key);
    });
  };
  append(childrenByKey.get("root") ?? [], 1);
  return rows;
});
const rowIndexes = computed(() => new Map(treeRows.value.map((row, index) => [row.item.key, index])));
// 触屏加高行便于点中，虚拟列表按同一行高计算。
const rowHeight = touchScreen ? 36 : 28;
// ACT: 数据与展开状态完整保留，只挂载可见行和少量缓冲；目录仍按需读取。
const treeVirtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>(computed(() => {
  const sourceIndex = rowIndexes.value.get(draggedKey.value ?? "");
  return {
    count: treeRows.value.length,
    getScrollElement: () => treeContent.value ?? null,
    getItemKey: (index: number) => treeRows.value[index]!.item.key,
    estimateSize: () => rowHeight,
    overscan: 6,
    rangeExtractor: range => {
      const indexes = defaultRangeExtractor(range);
      // 保留拖拽源行，避免滚出视口时 DOM 被回收而取消原生拖拽。
      if (sourceIndex !== undefined && !indexes.includes(sourceIndex)) indexes.push(sourceIndex);
      return indexes.sort((left, right) => left - right);
    },
    useAnimationFrameWithResizeObserver: true,
  };
}));
const visibleRows = computed(() => treeVirtualizer.value.getVirtualItems().map(item => ({ row: treeRows.value[item.index]!, data: treeRows.value[item.index]!.item, index: item.index, start: item.start })));
const activeRowId = computed(() => {
  const row = visibleRows.value.find(({ row }) => row.item.key === focusedItem.value?.key);
  return row ? `${treeId}-${row.index}` : undefined;
});

function pathIdentity(path: string) {
  const normalized = path.replaceAll("\\", "/").replace(/\/+$/, "");
  return /^(?:[a-z]:[\\/]|\\\\|\/\/)/i.test(directory.value ?? "") ? normalized.toLowerCase() : normalized;
}
function storageKey(workspaceDirectory = directory.value ?? "") {
  const normalized = workspaceDirectory.replaceAll("\\", "/").replace(/\/+$/, "");
  return `toonflow:documentTree:${/^(?:[a-z]:[\\/]|\\\\|\/\/)/i.test(workspaceDirectory) ? normalized.toLowerCase() : normalized}`;
}
function persistTreeState(workspaceDirectory = directory.value) {
  if (!workspaceDirectory) return;
  try { settingsStorage.setItem(storageKey(workspaceDirectory), JSON.stringify({ expandedKeys: expandedKeys.value })); }
  catch { ElMessage.warning("Could not save the file tree state"); }
}
function loadTreeState() {
  expandedKeys.value = [];
  if (!directory.value) return;
  try {
    const state = JSON.parse(settingsStorage.getItem(storageKey()) ?? "{}");
    if (Array.isArray(state.expandedKeys)) expandedKeys.value = state.expandedKeys.filter((key: unknown) => typeof key === "string");
  } catch { /* 无效的本地状态不影响文件读取。 */ }
}
function expandNode(item: FileTreeItem) {
  if (searchTerm.value.trim() || item.isLeaf) return;
  if (!expandedSet.value.has(item.key)) { expandedKeys.value.push(item.key); persistTreeState(); }
  void loadChildren(item);
}
function collapseNode(item: FileTreeItem) {
  if (searchTerm.value.trim()) return;
  expandedKeys.value = expandedKeys.value.filter(key => {
    try { const path = JSON.parse(key)[1] as string; return key !== item.key && !path.startsWith(`${item.path}/`); }
    catch { return false; }
  });
  persistTreeState();
}
function relocateExpansion(source: string, target?: string) {
  const identity = pathIdentity(source);
  expandedKeys.value = expandedKeys.value.flatMap(key => {
    try {
      const parts = JSON.parse(key) as string[];
      const path = parts[1]!;
      if (pathIdentity(path) !== identity && !pathIdentity(path).startsWith(`${identity}/`)) return [key];
      if (!target) return [];
      parts[1] = target + path.slice(source.length);
      return [JSON.stringify(parts)];
    } catch { return []; }
  });
  persistTreeState();
}
function toggleChecked(item: FileTreeItem) {
  focusRow(item);
  if (!item.path || item.type === "node") return;
  checkedItems.value = checkedKeys.value.has(item.key) ? checkedItems.value.filter(entry => entry.key !== item.key) : [...checkedItems.value, item];
}
function toggleMultiple() { multiple.value = !multiple.value; checkedItems.value = []; }
function currentItem() {
  const index = rowIndexes.value.get(focusedItem.value?.key ?? currentKey.value ?? "");
  return index === undefined ? rootItem.value : treeRows.value[index]!.item;
}
function focusRow(item: FileTreeItem, scroll = false) {
  focusedItem.value = item;
  currentKey.value = item.key;
  treeContent.value?.focus({ preventScroll: true });
  const index = rowIndexes.value.get(item.key);
  if (scroll && index !== undefined) treeVirtualizer.value.scrollToIndex(index, { align: "auto" });
}
function toggleExpanded(item: FileTreeItem) {
  if (item.isLeaf || searchTerm.value.trim()) return;
  if (expandedSet.value.has(item.key)) collapseNode(item);
  else expandNode(item);
}
function clickRow(item: FileTreeItem) {
  focusRow(item);
  toggleExpanded(item);
  selectNode(item, true);
}
function selectedItems(item: FileTreeItem) {
  const items = multiple.value && checkedItems.value.length && (!item.path || checkedItems.value.some(checked => checked.key === item.key)) ? checkedItems.value : [item];
  return items.filter(candidate => candidate.path && candidate.type !== "node" && !items.some(parent => parent !== candidate
    && parent.type === "directory" && pathIdentity(candidate.path).startsWith(`${pathIdentity(parent.path)}/`)));
}
function clearDropTarget() {
  clearTimeout(expandTimer);
  expandTimer = undefined;
  dropTargetKey.value = undefined;
}
function clearDrag() { dragged.value = undefined; draggedKey.value = undefined; clearDropTarget(); }
function startDrag(event: DragEvent, item: FileTreeItem) {
  clearDrag();
  if (!directory.value || busy.value || creating.value || item.type === "node" || !event.dataTransfer) { event.preventDefault(); return; }
  const items = selectedItems(item);
  if (!items.length) { event.preventDefault(); return; }
  locatingKey = undefined;
  menu.value?.handleClose();
  // 使用路径快照，避免拖拽期间选中项或目录展开发生变化。
  dragged.value = { directory: directory.value, items: items.map(entry => ({ ...entry })), cut: true };
  draggedKey.value = item.key;
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData(treeDragType, treeId);
}
function canDrop(item: FileTreeItem) {
  const source = dragged.value;
  if (!source || source.directory !== directory.value || busy.value || creating.value || item.type !== "directory") return false;
  const destination = pathIdentity(item.path);
  return source.items.every(entry => entry.type !== "directory" || (destination !== pathIdentity(entry.path) && !destination.startsWith(`${pathIdentity(entry.path)}/`)))
    && source.items.some(entry => pathIdentity(parentPath(entry.path)) !== destination);
}
function dragOver(event: DragEvent, item: FileTreeItem) {
  if (!event.dataTransfer?.types.includes(treeDragType) || !canDrop(item)) {
    clearDropTarget();
    // 事件在这里停止冒泡，窗口上的拦截收不到：不取消默认行为时 dropEffect 不生效，拖进来的外部文件松手会被浏览器直接打开。
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
    return;
  }
  event.preventDefault();
  event.dataTransfer.dropEffect = "move";
  if (dropTargetKey.value === item.key) return;
  clearDropTarget();
  dropTargetKey.value = item.key;
  if (item.path && !expandedSet.value.has(item.key)) expandTimer = setTimeout(() => expandNode(item), 650);
}
function dragLeave(event: DragEvent) {
  if (event.currentTarget instanceof Element && event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
  clearDropTarget();
}
async function dropFiles(event: DragEvent, item: FileTreeItem) {
  if (!event.dataTransfer?.types.includes(treeDragType)) return;
  event.preventDefault();
  const source = event.dataTransfer.getData(treeDragType) === treeId && canDrop(item) ? dragged.value : undefined;
  clearDrag();
  if (!source) return;
  await handleCommand("paste", item, source);
}
function runChecked(command: string) { menuItem.value = rootItem.value; void handleCommand(command); }
function isCut(item: FileTreeItem) { return clipboard.value?.cut && clipboard.value.items.some(source => pathIdentity(source.path) === pathIdentity(item.path)); }

function itemIcon(item: FileTreeItem) {
  if (!directory.value || item.type !== "file") return;
  return extensionIcon({ kind: "file", directory: directory.value, path: item.path, label: item.name });
}
function itemTitle(item: FileTreeItem) {
  return item.displayLabel ? `${item.displayLabel}\nID: ${item.nodeId}\n${item.path}\n${item.nodeLocations?.join("\n") ?? ""}`
    : item.type === "node" ? `${item.name}\nID: ${item.nodeId}\n${item.path}` : searchTerm.value.trim() ? item.path : item.name;
}
onMounted(() => { void listExtensions().catch(showActionError); });

async function openMenu(event: Event, item: FileTreeItem) {
  event.preventDefault();
  event.stopPropagation();
  menu.value?.handleClose();
  menuItem.value = item;
  focusRow(item);
  const target = event instanceof KeyboardEvent ? document.getElementById(`${treeId}-${rowIndexes.value.get(item.key)}`) ?? treeContent.value
    : event.target instanceof Element ? event.target.closest<HTMLElement>(".treeRow, .treeContent") : undefined;
  const rect = event instanceof MouseEvent ? new DOMRect(event.clientX, event.clientY, 0, 0) : target?.getBoundingClientRect() ?? new DOMRect();
  menuAnchor.value = { getBoundingClientRect: () => rect };
  await nextTick();
  menu.value?.handleOpen();
}

function openBackgroundMenu(event: MouseEvent) {
  if (directory.value) void openMenu(event, rootItem.value);
}

function onTreeKeydown(event: KeyboardEvent) {
  if (!(event.target instanceof HTMLElement) || event.target.closest("input, textarea, [contenteditable='true']")) return;
  locatingKey = undefined;
  const item = currentItem();
  const index = rowIndexes.value.get(item.key) ?? -1;
  if (!event.ctrlKey && !event.metaKey && !event.altKey && ["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Home", "End", "Enter", " "].includes(event.key)) {
    event.preventDefault();
    event.stopPropagation();
    let target: TreeRow | undefined;
    if (event.key === "ArrowDown") target = treeRows.value[Math.min(index + 1, treeRows.value.length - 1)];
    else if (event.key === "ArrowUp") target = treeRows.value[Math.max(0, index - 1)];
    else if (event.key === "Home") target = treeRows.value[0];
    else if (event.key === "End") target = treeRows.value.at(-1);
    else if (event.key === "ArrowRight" && !item.isLeaf && !searchTerm.value.trim()) {
      if (!expandedSet.value.has(item.key)) expandNode(item);
      else if (treeRows.value[index + 1]?.parentKey === item.key) target = treeRows.value[index + 1];
    } else if (event.key === "ArrowLeft" && !searchTerm.value.trim()) {
      if (expandedSet.value.has(item.key)) collapseNode(item);
      else { const parentIndex = rowIndexes.value.get(treeRows.value[index]?.parentKey ?? ""); if (parentIndex !== undefined) target = treeRows.value[parentIndex]; }
    } else if (item.path && event.key === "Enter") { toggleExpanded(item); selectNode(item, false); }
    else if (item.path && event.key === " ") { if (multiple.value) toggleChecked(item); else toggleExpanded(item); }
    if (target) focusRow(target.item, true);
    return;
  }
  if ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu") {
    void openMenu(event, item);
    return;
  }
  if (busy.value || creating.value) return;
  const modifier = (event.ctrlKey || event.metaKey) && !event.altKey;
  const command = modifier && event.key.toLowerCase() === "c" ? "copy"
    : modifier && event.key.toLowerCase() === "x" ? "cut"
    : modifier && event.key.toLowerCase() === "v" ? "paste"
    : !modifier && event.key === "F2" ? "rename"
    : !modifier && event.key === "Delete" ? "delete" : undefined;
  if (!command || (item.type === "node" && command !== "delete") || (!item.path && command !== "paste" && !checkedItems.value.length)) return;
  event.preventDefault();
  event.stopPropagation();
  menuItem.value = item;
  void handleCommand(command);
}

function parentPath(path: string) { return path.split(/[\\/]/).slice(0, -1).join("/"); }
function childPath(parent: string, name: string) { return parent ? `${parent}/${name}` : name; }

async function executeFileAction(action: FileAction, item: FileTreeItem, target?: string) {
  const execute = props.params?.params.executeFileAction;
  if (!execute) throw new Error("File operations are not ready yet. Please try again shortly.");
  await execute(action, item, target);
}

function showActionError(error: unknown) {
  if (error === "cancel" || error === "close") return;
  const message = axios.isAxiosError<{ message?: string }>(error) ? error.response?.data?.message : undefined;
  ElMessage.error(message || (error instanceof Error ? error.message : "File operation failed"));
}

async function handleCommand(command: string, item = menuItem.value, source = clipboard.value) {
  const currentDirectory = directory.value;
  menu.value?.handleClose();
  if (!item || !currentDirectory || busy.value || creating.value) return;
  if (command === "newFile" || command === "newFolder") return createEntry(command === "newFolder", item);
  busy.value = true;
  let changed = false;
  let completed = 0;
  let total = 1;
  try {
    if (command === "focusNode" && item.type === "node" && item.nodeId) {
      const focusNode = props.params?.params.focusNode;
      if (!focusNode) throw new Error("The canvas is not ready");
      await focusNode(currentDirectory, item.path, item.nodeId);
      return;
    }
    if (command === "copyPath" || command === "copyAbsolutePath") {
      const separator = currentDirectory.includes("\\") ? "\\" : "/";
      const absolutePath = item.path ? currentDirectory.replace(/[\\/]+$/, "") + separator + item.path.replace(/[\\/]/g, separator) : currentDirectory;
      await writeClipboardText(command === "copyPath" ? item.path || "." : absolutePath);
      return;
    }
    if (item.type === "node" && (command !== "delete" || item.nodeType === "canvasGroup")) return;
    if (command === "copy" || command === "cut") {
      const items = selectedItems(item);
      if (items.length) clipboard.value = { directory: currentDirectory, items: items.map(item => ({ ...item })), cut: command === "cut" };
      return;
    }
    if (command === "paste") {
      if (!source || source.directory !== currentDirectory) return;
      const usingClipboard = source === clipboard.value;
      const destination = item.type === "directory" ? item.path : parentPath(item.path);
      const { entries } = await useWorkspaceFiles(currentDirectory).list(destination);
      const names = new Set(entries.map(entry => pathIdentity(entry.name)));
      total = source.items.length;
      // ACT: 批量文件操作逐项协调，已完成项保留；错误明确报告进度，剩余剪切项可继续粘贴。
      for (const entry of [...source.items]) {
        if (currentDirectory !== directory.value) throw new Error("The working directory changed");
        const from = pathIdentity(entry.path);
        const to = pathIdentity(destination);
        if (entry.type === "directory" && (to === from || to.startsWith(`${from}/`))) throw new Error("Cannot paste a folder into itself or its subfolders");
        let name = entry.name;
        if (!source.cut) {
          const dot = entry.type === "directory" ? -1 : name.lastIndexOf(".");
          const stem = dot > 0 ? name.slice(0, dot) : name;
          const suffix = dot > 0 ? name.slice(dot) : "";
          for (let index = 1; names.has(pathIdentity(name)); index++) name = `${stem} copy${index === 1 ? "" : ` ${index}`}${suffix}`;
        }
        const target = childPath(destination, name);
        if (!source.cut || pathIdentity(target) !== from) {
          await executeFileAction(source.cut ? "move" : "copy", entry, target);
          if (currentDirectory !== directory.value) throw new Error("The working directory changed");
          if (source.cut) relocateExpansion(entry.path, target);
          changed = true;
        }
        names.add(pathIdentity(name));
        completed++;
        if (source.cut && usingClipboard) clipboard.value = { ...source, items: source.items.filter(candidate => candidate !== entry) };
        if (source.cut) source.items = source.items.filter(candidate => candidate !== entry);
      }
      if (source.cut && usingClipboard) clipboard.value = undefined;
    } else if (command === "rename" && item.path) {
      const { value } = await ElMessageBox.prompt("Name", "Rename", {
        inputValue: item.name,
        inputValidator: value => !!value?.trim() && !/[\\/\0]/.test(value) && ![".", ".."].includes(value.trim()) || "Enter a valid name without slashes",
        confirmButtonText: "Save", cancelButtonText: "Cancel",
      });
      if (value.trim() === item.name || currentDirectory !== directory.value) return;
      const target = childPath(parentPath(item.path), value.trim());
      await executeFileAction("rename", item, target);
      relocateExpansion(item.path, target);
      changed = true;
      completed++;
      clipboard.value = undefined;
    } else if (command === "delete") {
      const items = item.type === "node" ? [item] : selectedItems(item);
      if (!items.length) return;
      total = items.length;
      const detail = item.type === "node" ? t`This node will be removed from the canvas.` : items.some(item => item.type === "directory" || item.type === "canvas") ? t`All contents of the selected folders and all canvas nodes will be deleted.` : "";
      await ElMessageBox.confirm(`删除${items.length === 1 ? `“${items[0]!.name}”` : `这 ${items.length} 项`}?${detail}This action cannot be undone.`, item.type === "node" ? "Delete node" : "Delete file", { type: "warning", confirmButtonText: "Delete", cancelButtonText: "Cancel", closeOnClickModal: false });
      if (currentDirectory !== directory.value) return;
      for (const entry of items) {
        if (currentDirectory !== directory.value) throw new Error("The working directory changed");
        await executeFileAction("delete", entry);
        if (entry.type !== "node" && directory.value === currentDirectory) relocateExpansion(entry.path);
        completed++;
        changed = true;
      }
      clipboard.value = undefined;
    } else if (command === "reveal" || command === "openWith") {
      await executeFileAction(command, item);
      return;
    } else return;
    if (total > 1) ElMessage.success(`Completed ${completed} of ${total}`);
  } catch (error) {
    if (total > 1 && error !== "cancel" && error !== "close") {
      const message = axios.isAxiosError<{ message?: string }>(error) ? error.response?.data?.message : error instanceof Error ? error.message : translate("File operation failed");
      ElMessage.error(`Completed ${completed} of ${total}; not done: ${message}`);
    } else showActionError(error);
  } finally { busy.value = false; if (changed && currentDirectory === directory.value) refreshTree(); }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function canvasItems(canvas: Record<string, unknown>, path: string): FileTreeItem[] {
  if (!Array.isArray(canvas.nodes)) return [];
  const items = canvas.nodes.flatMap((node): FileTreeItem[] => {
    if (!isRecord(node) || typeof node.id !== "string" || !node.id || !isRecord(node.data)) return [];
    return [{
      key: JSON.stringify(["node", path, node.id]),
      name: typeof node.data.label === "string" && node.data.label.trim() ? node.data.label : node.id,
      path,
      type: "node",
      nodeId: node.id,
      nodeType: typeof node.type === "string" ? node.type : undefined,
      parentKey: typeof node.parentNode === "string" ? JSON.stringify(["node", path, node.parentNode]) : undefined,
      isLeaf: node.type !== "canvasGroup",
    }];
  }).sort((left, right) => Number(left.isLeaf) - Number(right.isLeaf) || left.name.localeCompare(right.name, "zh-CN", { numeric: true }));
  const byKey = new Map(items.map(item => [item.key, item]));
  for (const item of items) if (byKey.get(item.parentKey ?? "")?.nodeType !== "canvasGroup") item.parentKey = undefined;
  const visited = new Set<string>();
  for (const item of items) {
    const ancestors = new Set<string>();
    let current: FileTreeItem | undefined = item;
    while (current && !visited.has(current.key)) {
      ancestors.add(current.key);
      if (current.parentKey && ancestors.has(current.parentKey)) current.parentKey = undefined;
      current = byKey.get(current.parentKey ?? "");
    }
    for (const key of ancestors) visited.add(key);
  }
  return items;
}

function fileExtension(item: FileTreeItem) {
  if (item.type === "canvas") return "json";
  const index = item.name.lastIndexOf(".");
  return index > 0 ? item.name.slice(index + 1).toLowerCase() : "";
}

function selectNode(item: FileTreeItem, preview = false) {
  focusedItem.value = item;
  if (searchTerm.value.trim() && (item.type === "directory" || item.type === "canvas" || item.nodeType === "canvasGroup")) { locateItem(item); return; }
  if (item.nodeType === "canvasGroup") return;
  const selection: TreeSelection | undefined = item.type === "node" && item.nodeId
    ? { canvasPath: item.path, nodeId: item.nodeId, label: item.name }
    : item.type === "file" || item.type === "canvas" ? { filePath: item.path, label: item.name } : undefined;
  if (!selection) return;
  emit("selectNode", selection);
  emit("open", selection, preview);
  props.params?.params.open(selection, preview);
}

function syncCurrentSelection() {
  const selection = activeSelection.value;
  const canvasKey = selection && "filePath" in selection ? JSON.stringify(["canvas", selection.filePath]) : "";
  const key = locatingKey ?? (!selection ? undefined : "nodeId" in selection
    ? JSON.stringify(["node", selection.canvasPath, selection.nodeId])
    : rowIndexes.value.has(canvasKey) ? canvasKey : JSON.stringify(["file", selection.filePath]));
  currentKey.value = key;
  if (locatingKey) {
    const index = rowIndexes.value.get(locatingKey);
    if (index !== undefined) {
      focusRow(treeRows.value[index]!.item);
      treeVirtualizer.value.scrollToIndex(index, { align: "center" });
      if (!loadingKeys.size) locatingKey = undefined;
    }
  }
}
watch([activeSelection, treeRows, () => loadingKeys.size], syncCurrentSelection, { immediate: true, flush: "post" });
watch(activeSelection, () => { focusedItem.value = undefined; });

function refreshTree() {
  clearDrag();
  treeController.abort();
  treeController = new AbortController();
  assetNodes.clear();
  treeVersion.value++;
  childrenByKey.clear();
  pendingLoads.clear();
  loadingKeys.clear();
  loadError.value = "";
  checkedItems.value = [];
  if (directory.value) void loadChildren(rootItem.value);
}

function locateItem(item: FileTreeItem) {
  const parts = item.path.split("/");
  const keys = parts.slice(0, -1).map((_part, index) => JSON.stringify(["directory", parts.slice(0, index + 1).join("/")]));
  if (item.type === "node") keys.push(JSON.stringify(["canvas", item.path]));
  if (item.type === "directory" || item.type === "canvas" || item.nodeType === "canvasGroup") keys.push(item.key);
  expandedKeys.value = [...new Set([...expandedKeys.value, ...keys])];
  locatingKey = item.key;
  searchTerm.value = "";
  persistTreeState();
  refreshTree();
}
function locateCurrent() {
  const selection = activeSelection.value;
  if (!selection) return;
  locateItem("nodeId" in selection
    ? { key: JSON.stringify(["node", selection.canvasPath, selection.nodeId]), path: selection.canvasPath, name: selection.label, type: "node", nodeId: selection.nodeId }
    : { key: JSON.stringify(["file", selection.filePath]), path: selection.filePath, name: selection.label, type: "file" });
}

const creating = ref(false);

async function createEntry(folder: boolean, item = currentItem()) {
  const currentDirectory = directory.value;
  if (!currentDirectory || creating.value || busy.value) return;
  const destination = item.type === "directory" ? item.path : parentPath(item.path);
  let value: string;
  try {
    ({ value } = await ElMessageBox.prompt(`Create a ${folder ? "folder" : "file"} in “${destination || "Workspace root"}”`, folder ? "New folder" : "New file", {
      inputValue: folder ? "New folder" : "Document.md",
      inputValidator: name => !!name?.trim() && !/[\\/\0]/.test(name) && ![".", ".."].includes(name.trim()) || "Enter a valid name without slashes",
      confirmButtonText: "Create",
      cancelButtonText: "Cancel",
    }));
  } catch {
    return;
  }
  const name = value.trim();
  const path = childPath(destination, name);
  if (currentDirectory !== directory.value) return;
  creating.value = true;
  try {
    const entry: FileTreeItem = { key: JSON.stringify([folder ? "directory" : "file", path]), name, path, type: folder ? "directory" : "file", isLeaf: !folder };
    await executeFileAction(folder ? "mkdir" : "create", entry);
    if (currentDirectory === directory.value) {
      locateItem(entry);
      if (!folder && (await extensionCandidates({ kind: "file", directory: currentDirectory, path, label: name })).length) selectNode(entry);
    }
  } catch (error) {
    const message = axios.isAxiosError<{ message?: string }>(error) ? error.response?.data?.message : undefined;
    ElMessage.error(message || (error instanceof Error ? error.message : "Could not create the file"));
  } finally {
    creating.value = false;
  }
}

watch(directory, () => { clipboard.value = undefined; focusedItem.value = undefined; locatingKey = undefined; menu.value?.handleClose(); loadTreeState(); refreshTree(); }, { flush: "sync", immediate: true });
watch(() => props.params?.params.revision, refreshTree);
onBeforeUnmount(() => { clearDrag(); treeVersion.value++; searchRevision++; treeController.abort(); assetNodes.clear(); menu.value?.handleClose(); });

async function readCanvasItems(currentDirectory: string, path: string, signal: AbortSignal) {
  signal.throwIfAborted();
  if (props.params?.params.readNodes) {
    const nodes = await props.params.params.readNodes(currentDirectory, { canvasPath: path, includeGroups: true, signal });
    return canvasItems({ nodes: nodes.map(node => ({ id: node.nodeId, type: node.nodeType, parentNode: node.parentNode, data: { label: node.label } })) }, path);
  }
  const canvas = await useWorkspaceFiles(currentDirectory).readJson(path, signal);
  if (!isRecord(canvas) || !isCanvasDocument(canvas) || !Array.isArray(canvas.nodes)) throw new Error("Not a valid canvas file");
  return canvasItems(canvas, path);
}

function readNodeIndex(currentDirectory: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const cached = assetNodes.get(signal);
  if (cached) return cached;
  // ACT: 素材归属才扫描全部画布；搜索与树各自持有可取消的缓存，失败不缓存。
  const pending = (props.params?.params.readNodes(currentDirectory, { signal, onError: (path, error) => {
    if (!signal.aborted && currentDirectory === directory.value) loadError.value = `Could not read the nodes in “${path}”; other files are still usable: ${error instanceof Error ? error.message : "check the file"}`;
  } }) ?? Promise.resolve([])).then(nodes => {
    const index = new Map<string, DocumentNode[]>();
    for (const node of nodes) {
      const key = pathIdentity(node.nodeId);
      const entries = index.get(key);
      if (entries) entries.push(node);
      else index.set(key, [node]);
    }
    return index;
  }).catch(error => {
    if (assetNodes.get(signal) === pending) assetNodes.delete(signal);
    throw error;
  });
  assetNodes.set(signal, pending);
  return pending;
}

async function readDirectory(currentDirectory: string, path: string, signal: AbortSignal) {
  const version = treeVersion.value;
  const files = useWorkspaceFiles(currentDirectory);
  signal.throwIfAborted();
  const { entries } = await files.list(path, signal);
  signal.throwIfAborted();
  if (version !== treeVersion.value || currentDirectory !== directory.value) return [];
  let nodeIndex: Map<string, DocumentNode[]> | undefined;
  if (pathIdentity(path) === pathIdentity("assets") && props.params?.params.readNodes) {
    try { nodeIndex = await readNodeIndex(currentDirectory, signal); }
    catch (error) {
      signal.throwIfAborted();
      if (currentDirectory === directory.value && version === treeVersion.value) loadError.value = `Could not read the node names; showing the original folder names: ${error instanceof Error ? error.message : "refresh and try again"}`;
    }
  }
  const items: FileTreeItem[] = [];
  let cursor = 0;
  // 固定四个读取任务，避免大目录一次创建、排队成千上万个 JSON 请求。
  await Promise.all(Array.from({ length: Math.min(4, entries.length) }, async () => {
    while (cursor < entries.length) {
      signal.throwIfAborted();
      const entry = entries[cursor++]!;
      const item: FileTreeItem = { ...entry, key: JSON.stringify([entry.type, entry.path]), isLeaf: entry.type === "file" || undefined };
      const nodes = entry.type === "directory" ? nodeIndex?.get(pathIdentity(entry.name)) : undefined;
      if (nodes?.length) {
        const types = new Set(nodes.map(node => node.nodeType));
        items.push({ ...item, displayLabel: [...new Set(nodes.map(node => node.label))].join(" / "), nodeId: entry.name,
          nodeType: types.size === 1 ? nodes[0]!.nodeType : undefined,
          nodeLocations: nodes.map(node => `${node.label} · ${node.canvasPath}`) });
        continue;
      }
      if (entry.type !== "file" || !entry.name.toLowerCase().endsWith(".json")) { items.push(item); continue; }
      try {
        const canvas = await isCanvasFile(files, entry.path, signal);
        if (canvas !== undefined) items.push(canvas ? { ...item, key: JSON.stringify(["canvas", entry.path]), type: "canvas", isLeaf: undefined } : item);
      } catch (error) {
        signal.throwIfAborted();
        items.push(item);
        if (version === treeVersion.value && currentDirectory === directory.value) loadError.value = `Could not recognize “${entry.path}”; other files are still usable: ${error instanceof Error ? error.message : "check the file"}`;
      }
    }
  }));
  return items.sort((left, right) => Number(left.type !== "directory") - Number(right.type !== "directory")
    || fileExtension(left).localeCompare(fileExtension(right), "zh-CN") || (left.displayLabel || left.name).localeCompare(right.displayLabel || right.name, "zh-CN", { numeric: true }));
}

watch([searchTerm, directory, treeVersion], ([term, currentDirectory], _previous, onCleanup) => {
  const revision = ++searchRevision;
  const query = term.trim().toLocaleLowerCase();
  focusedItem.value = undefined;
  treeVirtualizer.value.scrollToOffset(0);
  searchResults.value = [];
  searching.value = false;
  checkedItems.value = [];
  if (!query || !currentDirectory) return;
  const controller = new AbortController();
  const timer = setTimeout(async () => {
    searching.value = true;
    const results: FileTreeItem[] = [];
    const pending = [""];
    try {
      // ACT: 搜索按目录逐层读取完整文件名和节点名，不缓存内容；大工作区可改为服务端索引。
      for (let index = 0; index < pending.length; index++) {
        let items: FileTreeItem[];
        try { items = await readDirectory(currentDirectory, pending[index]!, controller.signal); }
        catch (error) {
          controller.signal.throwIfAborted();
          if (revision === searchRevision) loadError.value = `Skipped unreadable folder “${pending[index] || "workspace"}”: ${error instanceof Error ? error.message : "check permissions"}`;
          continue;
        }
        if (revision !== searchRevision) return;
        for (const item of items) {
          if (`${item.displayLabel ?? ""}\n${item.name}\n${item.path}`.toLocaleLowerCase().includes(query)) results.push({ ...item, isLeaf: true });
          if (item.type === "directory") pending.push(item.path);
          if (item.type === "canvas") {
            try {
              const nodes = await readCanvasItems(currentDirectory, item.path, controller.signal);
              if (revision !== searchRevision) return;
              results.push(...nodes.filter(node => `${node.name}\n${node.nodeId}\n${node.path}`.toLocaleLowerCase().includes(query)).map(node => ({ ...node, isLeaf: true })));
            } catch (error) {
              controller.signal.throwIfAborted();
              if (revision === searchRevision) loadError.value = `Skipped unreadable canvas “${item.path}”: ${error instanceof Error ? error.message : "check the file"}`;
            }
          }
        }
        searchResults.value = [...results];
      }
      void nextTick(syncCurrentSelection);
    } catch (error) { if (revision === searchRevision) loadError.value = error instanceof Error ? error.message : "File search failed"; }
    finally { if (revision === searchRevision) searching.value = false; }
  }, 200);
  onCleanup(() => { clearTimeout(timer); controller.abort(); assetNodes.delete(controller.signal); });
});

function loadChildren(item: FileTreeItem): Promise<void> {
  const currentDirectory = directory.value;
  const version = treeVersion.value;
  const signal = treeController.signal;
  const path = item.path;
  if (!currentDirectory || item.isLeaf || childrenByKey.has(item.key)) return Promise.resolve();
  const pending = pendingLoads.get(item.key);
  if (pending) return pending;
  loadError.value = "";
  loadingKeys.add(item.key);
  const task = (async () => {
    try {
      let items = await (item.type === "canvas" ? readCanvasItems(currentDirectory, path, signal) : readDirectory(currentDirectory, path, signal));
      if (version !== treeVersion.value || currentDirectory !== directory.value) return;
      if (item.type === "canvas") {
        const byKey = new Map(items.map(node => [node.key, node]));
        for (const node of items) if (!node.isLeaf) childrenByKey.set(node.key, []);
        for (const node of items) if (node.parentKey) childrenByKey.get(node.parentKey)!.push(node);
        let parentKey = byKey.get(locatingKey ?? "")?.parentKey;
        while (parentKey) {
          if (!expandedSet.value.has(parentKey)) expandedKeys.value.push(parentKey);
          parentKey = byKey.get(parentKey)?.parentKey;
        }
        if (locatingKey && byKey.has(locatingKey)) persistTreeState();
        items = items.filter(node => !node.parentKey);
      }
      childrenByKey.set(item.key, items);
      for (const child of items) if (expandedSet.value.has(child.key)) void loadChildren(child);
    } catch (error) {
      if (version === treeVersion.value && currentDirectory === directory.value) {
        const message = axios.isAxiosError<{ message?: string }>(error) ? error.response?.data?.message : undefined;
        loadError.value = `Could not read ${path || "workspace"}: ${message || (error instanceof Error ? error.message : "try again")}. Expand the folder again or refresh.`;
      }
    } finally {
      if (version === treeVersion.value) { pendingLoads.delete(item.key); loadingKeys.delete(item.key); }
    }
  })();
  pendingLoads.set(item.key, task);
  return task;
}
</script>

<style scoped lang="scss">
.fileTree {
  display: flex;
  flex-direction: column;
  height: 100%;
  box-sizing: border-box;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--el-bg-color-overlay);
  color: var(--el-text-color-regular);

  .dropTarget { outline: 1px solid var(--el-color-primary); outline-offset: -1px; background: var(--el-color-primary-light-9); }

  .treeHeader {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-shrink: 0;
    padding: 8px 10px 6px 8px;
    font-size: 12px;

    .treeActions {
      display: flex;
      align-items: center;
      gap: 2px;
    }

    .el-button {
      width: 24px;
      height: 24px;
      padding: 0;
    }
  }

  .loadError {
    flex-shrink: 0;
    margin-bottom: 8px;
  }

  .treeTools {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px;
    padding: 4px 8px 8px;
    :deep(.el-input) { flex: 1 1 100%; min-width: 0; margin-bottom: 3px; }
    :deep(.el-button) { margin-left: 0; flex-shrink: 0; }
  }
  .batchActions {
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 0 8px 6px;
    font-size: 11px;
    > span { flex: 1; }
    :deep(.el-button) { margin-left: 0; padding: 4px; }
  }

  .treeContent {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 0 4px 6px;
    overscroll-behavior: contain;
    outline: none;

    .emptyTree { padding: 18px 8px; text-align: center; font-size: 12px; color: var(--el-text-color-secondary); }
    .treeRows { position: relative; width: 100%; }
    .treeRow {
      position: absolute;
      top: 0;
      left: 0;
      display: flex;
      align-items: center;
      width: 100%;
      box-sizing: border-box;
      cursor: pointer;
      user-select: none;
      &:hover { background: var(--el-fill-color-light); }
      &.current { background: var(--el-color-primary-light-9); }
      :deep(.el-checkbox) { height: 100%; margin-right: 7px; }
      .expandIcon {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 24px;
        height: 100%;
        flex-shrink: 0;
        color: var(--el-text-color-placeholder);
        &.expanded:not(.loading) svg { transform: rotate(90deg); }
        &.loading svg { animation: treeLoading 1s linear infinite; }
      }
      .rowMore {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 36px;
        height: 100%;
        flex-shrink: 0;
        padding: 0;
        border: 0;
        background: none;
        color: var(--el-text-color-secondary);
        cursor: pointer;
      }
    }
    &:focus-visible .treeRow.focused { outline: 1px solid var(--el-color-primary); outline-offset: -1px; }

    .fileItem {
      display: flex;
      align-items: center;
      gap: 7px;
      flex: 1;
      min-width: 0;
      padding-right: 6px;
      font-size: 13px;
      &.cutItem { opacity: 0.5; }

      svg {
        flex-shrink: 0;
        color: var(--el-text-color-secondary);
      }
      .fileIcon { width: 16px; height: 16px; flex-shrink: 0; object-fit: contain; }
      .nodeId { flex-shrink: 0; color: var(--el-text-color-secondary); font: 10px Consolas, monospace; }

      .fileName {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        small { margin-left: 8px; color: var(--el-text-color-secondary); font-size: 10px; }
      }
    }
  }
}

.fileActionMenu {
  min-width: 170px;
  .deleteAction { color: var(--el-color-danger); }
}
@keyframes treeLoading { to { transform: rotate(360deg); } }
</style>
