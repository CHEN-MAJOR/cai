<script setup lang="ts">
import type { UsageDay, UsageModelBreakdown, UsageSummary } from "@cai/shared";
import { ChartColumn, LoaderCircle, RefreshCw, X } from "@lucide/vue";
import { computed, ref, toRef, watch } from "vue";
import { useModalFocus } from "../composables/useModalFocus";
import { fetchUsageSummary } from "../services/api";
import { useChatStore } from "../stores/chat";
import "./usage-dialog.scss";

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: [] }>();
const dialog = ref<HTMLElement | null>(null);
const summary = ref<UsageSummary | null>(null);
const loading = ref(false);
const error = ref("");
const chatStore = useChatStore();

useModalFocus(toRef(props, "open"), dialog);

watch(
  () => props.open,
  (open) => {
    if (open) void load();
  }
);

async function load() {
  if (loading.value) return;
  loading.value = true;
  error.value = "";
  try {
    summary.value = await fetchUsageSummary();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : "用量统计加载失败。";
  } finally {
    loading.value = false;
  }
}

const weekRange = computed(() => {
  if (!summary.value) return "";
  const start = new Date(summary.value.weekStart);
  const end = new Date(summary.value.weekEnd);
  end.setDate(end.getDate() - 1);
  return `${shortDateFromDate(start)} - ${shortDateFromDate(end)}`;
});

const maxDayValue = computed(() => {
  const days = summary.value?.byDay ?? [];
  return Math.max(1, ...days.map((day) => day.totalTokens || day.messages));
});

const todayKey = computed(() => localDateKey(new Date()));

const providerMarks: Record<string, string> = {
  openai: "O",
  deepseek: "DS",
  qwen: "Q",
  kimi: "K",
  gemini: "G",
  claude: "C",
  grok: "X",
  zhipu: "Z",
  minimax: "MM",
  doubao: "D",
  hunyuan: "H",
  siliconflow: "SF",
  openrouter: "OR",
  custom: "AI",
  mock: "M"
};

const providerLabels: Record<string, string> = {
  openai: "OpenAI",
  deepseek: "DeepSeek",
  qwen: "通义千问",
  kimi: "Kimi",
  gemini: "Google Gemini",
  claude: "Anthropic Claude",
  grok: "xAI Grok",
  zhipu: "智谱 GLM",
  minimax: "MiniMax",
  doubao: "豆包",
  hunyuan: "腾讯混元",
  siliconflow: "硅基流动",
  openrouter: "OpenRouter",
  custom: "自定义服务",
  mock: "本地模拟"
};

function dayBarHeight(day: UsageDay) {
  const value = day.totalTokens || day.messages;
  return `${Math.max(4, Math.round((value / maxDayValue.value) * 100))}%`;
}

function dayLabel(date: string) {
  const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  return weekdays[new Date(`${date}T00:00:00`).getDay()];
}

function shortDate(date: string) {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
}

function shortDateFromDate(date: Date) {
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

function localDateKey(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatNumber(value: number) {
  return value.toLocaleString("zh-CN");
}

function modelLabel(item: UsageModelBreakdown) {
  if (!item.provider && !item.model) return "未记录模型";
  const option = chatStore.aiModels.find((model) => model.provider === item.provider && model.model === item.model);
  if (option) return `${option.providerLabel} · ${option.label}`;
  const providerLabel = item.provider ? (providerLabels[item.provider] ?? item.provider) : "";
  return [providerLabel, item.model].filter(Boolean).join(" · ");
}

function providerMark(provider: string | null) {
  return providerMarks[provider ?? ""] ?? "AI";
}

function modelPercent(item: UsageModelBreakdown) {
  const total = summary.value?.week.totalTokens ?? 0;
  return total > 0 ? Math.min(100, Math.round((item.totalTokens / total) * 100)) : 0;
}

function close() {
  emit("close");
}
</script>

<template>
  <Transition name="usage-fade">
    <div v-if="open" class="usage-overlay" @click.self="close">
      <section ref="dialog" class="usage-dialog" role="dialog" aria-modal="true" aria-labelledby="usage-title">
        <header class="usage-header">
          <span class="usage-header-icon"><ChartColumn :size="18" /></span>
          <div>
            <p>USAGE ANALYTICS</p>
            <h2 id="usage-title">用量统计</h2>
          </div>
          <button class="usage-icon-button" type="button" title="刷新" :disabled="loading" @click="load">
            <RefreshCw :class="{ spin: loading }" :size="17" />
          </button>
          <button class="usage-icon-button" type="button" title="关闭" @click="close"><X :size="18" /></button>
        </header>

        <div class="usage-body">
          <div v-if="loading && !summary" class="usage-loading">
            <LoaderCircle class="spin" :size="22" /><span>正在统计本周用量</span>
          </div>
          <div v-else-if="error" class="usage-error">
            <span>{{ error }}</span><button type="button" @click="load">重试</button>
          </div>
          <template v-else-if="summary">
            <div class="usage-range">
              <span>本周</span>
              <strong>{{ weekRange }}</strong>
              <small v-if="summary.week.activeConversations">活跃 {{ summary.week.activeConversations }} 个会话</small>
            </div>

            <div class="usage-metrics">
              <div class="usage-metric">
                <span>新增会话</span><strong>{{ formatNumber(summary.week.conversations) }}</strong
                ><small>本周创建</small>
              </div>
              <div class="usage-metric">
                <span>消息</span><strong>{{ formatNumber(summary.week.messages) }}</strong
                ><small>{{ formatNumber(summary.week.userMessages) }} 条提问</small>
              </div>
              <div class="usage-metric">
                <span>AI 回复</span><strong>{{ formatNumber(summary.week.assistantMessages) }}</strong
                ><small>模型回答</small>
              </div>
              <div class="usage-metric">
                <span>Token</span><strong>{{ formatNumber(summary.week.totalTokens) }}</strong
                ><small
                  >{{ formatNumber(summary.week.promptTokens) }} 输入 /
                  {{ formatNumber(summary.week.completionTokens) }} 输出</small
                >
              </div>
            </div>

            <section v-if="summary.quota.weeklyTokenLimit > 0" class="usage-quota">
              <div class="usage-section-head">
                <h3>本周 Token 额度</h3>
                <small
                  >{{ formatNumber(summary.quota.used) }} / {{ formatNumber(summary.quota.weeklyTokenLimit) }}</small
                >
              </div>
              <div class="usage-progress">
                <span
                  :class="{ warning: (summary.quota.percent ?? 0) >= 80 }"
                  :style="{ width: `${summary.quota.percent ?? 0}%` }"
                />
              </div>
              <p>
                剩余 {{ formatNumber(summary.quota.remaining ?? 0) }} Token · 已使用 {{ summary.quota.percent ?? 0 }}%
              </p>
            </section>
            <section v-else class="usage-quota usage-quota-unset">
              <div class="usage-section-head">
                <h3>本周 Token 额度</h3>
                <small>未设置</small>
              </div>
              <p>在服务端设置 WEEKLY_TOKEN_QUOTA 后，这里会显示剩余额度。</p>
            </section>

            <section class="usage-chart">
              <div class="usage-section-head">
                <h3>每日用量</h3>
                <small>Token / 消息</small>
              </div>
              <div class="usage-bars">
                <div
                  v-for="day in summary.byDay"
                  :key="day.date"
                  class="usage-bar-item"
                  :class="{ today: day.date === todayKey }"
                >
                  <em>{{ formatNumber(day.totalTokens || day.messages) }}</em>
                  <div class="usage-bar-track"><span :style="{ height: dayBarHeight(day) }" /></div>
                  <strong>{{ dayLabel(day.date) }}</strong>
                  <small>{{ shortDate(day.date) }}</small>
                </div>
              </div>
            </section>

            <section class="usage-models">
              <div class="usage-section-head">
                <h3>模型分布</h3>
                <small>本周 Token</small>
              </div>
              <p v-if="!summary.byModel.length" class="usage-empty">本周还没有模型调用记录。</p>
              <div
                v-for="item in summary.byModel"
                :key="`${item.provider ?? ''}::${item.model ?? ''}`"
                class="usage-model-row"
              >
                <span class="usage-model-mark" :data-provider="item.provider ?? ''">{{
                  providerMark(item.provider)
                }}</span>
                <div class="usage-model-copy">
                  <strong>{{ modelLabel(item) }}</strong><small
                    >{{ formatNumber(item.messages) }} 次回复 · {{ formatNumber(item.totalTokens) }} Token</small
                  >
                </div>
                <div class="usage-model-bar"><span :style="{ width: `${modelPercent(item)}%` }" /></div>
                <em>{{ modelPercent(item) }}%</em>
              </div>
            </section>

            <footer class="usage-footer">
              <span>全部累计</span>
              <strong>{{ formatNumber(summary.allTime.conversations) }} 会话</strong>
              <strong>{{ formatNumber(summary.allTime.messages) }} 消息</strong>
              <strong>{{ formatNumber(summary.allTime.totalTokens) }} Token</strong>
            </footer>
          </template>
        </div>
      </section>
    </div>
  </Transition>
</template>
