<template>
  <div class="workspaceAccount">
    <p class="lead">
      You are signed in through <strong>AI Content Studio</strong>. The workspace identity, token
      balance and usage below come from the studio — the canvas holds no account of its own.
    </p>

    <el-alert v-if="error" :title="error" type="error" :closable="false" showIcon />

    <div v-loading="loading" class="summaryGrid">
      <el-card class="summaryCard" shadow="never">
        <div class="summaryLabel">Workspace</div>
        <strong class="summaryValue">{{ workspaceLabel }}</strong>
        <div class="summarySub">{{ whoami?.role ? `role: ${whoami.role}` : "—" }}</div>
      </el-card>
      <el-card class="summaryCard" shadow="never">
        <div class="summaryLabel">Token balance</div>
        <strong class="summaryValue">{{ formatNumber(usage?.token_balance?.balance_tokens) }}</strong>
        <div class="summarySub">reserved {{ formatNumber(usage?.token_balance?.reserved_tokens) }}</div>
      </el-card>
      <el-card class="summaryCard" shadow="never">
        <div class="summaryLabel">Last 30 days</div>
        <strong class="summaryValue">{{ formatNumber(usage?.total_settled_tokens) }} settled</strong>
        <div class="summarySub">
          priced {{ formatNumber(usage?.total_priced_tokens) }} · unsettled {{ formatNumber(usage?.total_unsettled_tokens) }}
        </div>
      </el-card>
    </div>

    <el-card v-if="usage && usage.totals.length" class="usageCard" shadow="never">
      <div class="cardTitle">Usage by capability (last 30 days)</div>
      <el-table :data="usage.totals" size="small">
        <el-table-column prop="capability" label="Capability" min-width="130" />
        <el-table-column prop="events" label="Events" width="90" align="right" />
        <el-table-column label="Priced tokens" width="130" align="right">
          <template #default="{ row }">{{ formatNumber(row.priced_tokens) }}</template>
        </el-table-column>
        <el-table-column label="Settled tokens" width="130" align="right">
          <template #default="{ row }">{{ formatNumber(row.settled_tokens) }}</template>
        </el-table-column>
      </el-table>
    </el-card>

    <div class="actions">
      <el-button size="small" :loading="loading" @click="load">Refresh</el-button>
      <el-button v-if="studioUrl" size="small" tag="a" type="primary" plain :href="studioUrl" target="_blank" rel="noopener noreferrer">
        Open AI Content Studio
      </el-button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import http from "@/lib/http";
import { aicsApiBaseUrl } from "@/lib/aicsWorkspaceToken";

type Whoami = { workspace_id: string; ws: string; sub: string; role: string };
type UsageTotals = {
  capability: string; events: number; cost_micros: number; priced_tokens: number;
  settled_tokens: number; unsettled_tokens: number;
};
type UsageReport = {
  totals: UsageTotals[]; total_priced_tokens: number; total_settled_tokens: number;
  total_unsettled_tokens: number; token_balance: { balance_tokens: number; reserved_tokens: number };
};

const props = defineProps<{ visible?: boolean }>();
const loading = ref(false);
const error = ref("");
const whoami = ref<Whoami>();
const usage = ref<UsageReport>();
const studioUrl = ref("");

const workspaceLabel = computed(() => {
  const ws = whoami.value?.ws;
  return ws ? `${ws.slice(0, 8)}…` : "—";
});

function formatNumber(value: number | undefined | null) {
  return typeof value === "number" ? value.toLocaleString("en-US") : "—";
}

async function load() {
  if (loading.value) return;
  loading.value = true;
  error.value = "";
  try {
    const data = await http<{ whoami: Whoami; usage: UsageReport }>({ method: "GET", url: "/api/ai/aics/workspace" });
    whoami.value = data.whoami;
    usage.value = data.usage;
    const base = await aicsApiBaseUrl();
    studioUrl.value = base ? `${base}/workspaces` : "";
  } catch (err) {
    error.value = err instanceof Error ? err.message : "Could not read the workspace from the studio";
  } finally {
    loading.value = false;
  }
}

onMounted(() => { void load(); });
watch(() => props.visible, (value) => { if (value) void load(); });
</script>

<style scoped lang="scss">
.workspaceAccount {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.lead {
  margin: 0;
  color: var(--el-text-color-regular);
  font-size: 13px;
  line-height: 1.6;
}

.summaryGrid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 12px;
  min-height: 96px;
}

.summaryCard {
  border-radius: 10px;

  :deep(.el-card__body) {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 14px 16px;
  }
}

.summaryLabel {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.summaryValue {
  font-size: 20px;
  font-variant-numeric: tabular-nums;
  line-height: 1.3;
}

.summarySub {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.usageCard {
  border-radius: 10px;

  :deep(.el-card__body) {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 14px 16px;
  }
}

.cardTitle {
  font-size: 13px;
  font-weight: 600;
}

.actions {
  display: flex;
  gap: 8px;
}
</style>
