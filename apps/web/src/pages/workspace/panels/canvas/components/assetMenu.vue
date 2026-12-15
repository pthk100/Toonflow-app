<template>
  <el-dropdown ref="menu" trigger="contextmenu" virtualTriggering :virtualRef="menuAnchor" placement="bottom-start" :showArrow="false" :hideOnClick="false" popperClass="assetActionMenu" @command="handleCommand" @visibleChange="(opened: boolean) => { if (!opened) moveVisible = false; }">
    <template #dropdown>
      <assetMenuItems v-if="activeEntry" :canInsert="!!insert && activeEntry.type === 'file'" :isFile="activeEntry.type === 'file'" :busy="busy">
        <template #move>
          <el-popover v-model:visible="moveVisible" trigger="hover" placement="right-start" :width="220" :offset="0" :showArrow="false" :showAfter="0" :hideAfter="150" appendTo=".assetActionMenu">
            <template #reference>
              <span class="moveTrigger"><span class="moveLabel">Move to</span><icon-chevron-right :size="14" /></span>
            </template>
            <div class="moveDestinations" role="menu" aria-label="Move to folder" @click.stop @keydown.stop>
              <el-button text :icon="IconFolderPlus" :disabled="busy" role="menuitem" @click="createMoveFolder">New folder</el-button>
              <el-scrollbar maxHeight="260px">
                <el-button v-for="item in moveFolders" :key="item.path" text :icon="IconFolder" :disabled="busy || destinationDisabled(item.path)" role="menuitem" :title="item.label" @click="moveTo(item.path)">{{ item.label }}</el-button>
              </el-scrollbar>
            </div>
          </el-popover>
        </template>
      </assetMenuItems>
    </template>
  </el-dropdown>
</template>

<script setup lang="ts">
import { translate } from "@mymypanda/i18n/vue";
import { computed, nextTick, ref, shallowRef } from "vue";
import axios from "axios";
import saveFile from "@/lib/saveFile";
import { ElMessage, ElMessageBox, type DropdownInstance } from "element-plus";
import { IconChevronRight, IconFolder, IconFolderPlus } from "@tabler/icons-vue";
import assetMenuItems from "./assetMenuItems.vue";

type AssetEntry = { name: string; path: string; type: "file" | "directory"; children?: AssetEntry[] };
// insert：拖放到画布的替代入口，供触屏等无法原生拖放的场景把素材放到视口中心。
const props = defineProps<{ entries: AssetEntry[]; insert?: (path: string) => Promise<void> }>();
const emit = defineEmits<{ changed: [path?: string, target?: string] }>();
const menu = ref<DropdownInstance>();
const menuAnchor = shallowRef({ getBoundingClientRect: () => new DOMRect() });
const activeEntry = shallowRef<AssetEntry>();
const moveVisible = ref(false);
const busy = ref(false);
const parentPath = computed(() => activeEntry.value?.path.split("/").slice(0, -1).join("/") || ".");
const moveFolders = computed(() => {
  function flatten(items: AssetEntry[]): { label: string; path: string }[] {
    return items.filter(item => item.type === "directory").flatMap(item => [
      { label: item.path, path: item.path },
      ...flatten(item.children ?? []),
    ]);
  }
  return [{ label: translate("Asset library root"), path: "." }, ...flatten(props.entries)];
});

function destinationDisabled(path: string) {
  const entry = activeEntry.value;
  return path === parentPath.value || (entry?.type === "directory" && (path === entry.path || path.startsWith(entry.path + "/")));
}

async function openMenu(event: MouseEvent, entry: AssetEntry) {
  menu.value?.handleClose();
  moveVisible.value = false;
  activeEntry.value = entry;
  const target = event.currentTarget as HTMLElement;
  const rect = event.type === "contextmenu" ? new DOMRect(event.clientX, event.clientY, 0, 0) : target.getBoundingClientRect();
  menuAnchor.value = { getBoundingClientRect: () => rect };
  await nextTick();
  menu.value?.handleOpen();
}

function closeMenu() {
  moveVisible.value = false;
  menu.value?.handleClose();
}

function showError(error: unknown) {
  if (error === "cancel" || error === "close") return;
  ElMessage.error(axios.isAxiosError<{ message: string }>(error) ? error.response?.data.message || error.message : (error as Error).message);
}

async function relocate(entry: AssetEntry, target: string) {
  busy.value = true;
  try {
    await axios.post("/api/assets/rename", { path: entry.path, target });
    emit("changed", entry.path, target);
  } finally {
    busy.value = false;
  }
}

async function moveTo(directory: string) {
  const entry = activeEntry.value!;
  closeMenu();
  try {
    await relocate(entry, directory === "." ? entry.name : directory + "/" + entry.name);
  } catch (error) {
    showError(error);
  }
}

async function createMoveFolder() {
  const entry = activeEntry.value!;
  closeMenu();
  try {
    const { value } = await ElMessageBox.prompt("The new folder will be created in the asset library root", "New folder", {
      inputValue: "New folder",
      inputPattern: /^[^\\/]+$/,
      inputValidator: value => !!value?.trim() || "Enter a folder name",
      inputErrorMessage: "The name cannot contain slashes",
      confirmButtonText: "Create and move",
      cancelButtonText: "Cancel",
    });
    const name = value.trim();
    await axios.post("/api/assets/mkdir", { path: name });
    await relocate(entry, name + "/" + entry.name);
  } catch (error) {
    showError(error);
    emit("changed");
  }
}

async function handleCommand(command: string) {
  if (command === "move") {
    moveVisible.value = true;
    return;
  }
  const entry = activeEntry.value!;
  const parent = parentPath.value;
  closeMenu();
  try {
    if (command === "insert") await props.insert?.(entry.path);
    if (command === "download") {
      await saveFile(() => axios.get<Blob>("/api/assets/read", { params: { path: entry.path, download: true }, responseType: "blob" }).then(({ data }) => data), entry.name);
    }
    if (command === "rename") {
      const { value } = await ElMessageBox.prompt("Name", "Rename", {
        inputValue: entry.name,
        inputPattern: /^[^\\/]+$/,
        inputValidator: value => !!value?.trim() || "Enter a name",
        inputErrorMessage: "The name cannot contain slashes",
        confirmButtonText: "Save",
        cancelButtonText: "Cancel",
      });
      await relocate(entry, parent === "." ? value.trim() : parent + "/" + value.trim());
    }
    if (command === "delete") {
      await ElMessageBox.confirm(entry.type === "directory"
        ? `Delete the folder “${entry.name}” and all its contents? This cannot be undone.`
        : "Delete “" + entry.name + "”？", "Delete asset", { type: "warning", confirmButtonText: "Delete", cancelButtonText: "Cancel" });
      busy.value = true;
      try {
        await axios.delete("/api/assets/remove", { data: { path: entry.path } });
        emit("changed", entry.path);
      } finally {
        busy.value = false;
      }
    }
  } catch (error) {
    showError(error);
  }
}

defineExpose({ openMenu });
</script>

<style lang="scss" scoped>
.moveTrigger {
  display: flex;
  align-items: center;
  width: 100%;
}

.moveLabel {
  flex: 1;
  min-width: 132px;
}

.moveDestinations {
  .el-button {
    display: flex;
    justify-content: flex-start;
    width: 100%;
    margin: 0;
    padding: 8px;
    font-weight: normal;

    :deep(> span) {
      display: block;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  }
}
</style>
