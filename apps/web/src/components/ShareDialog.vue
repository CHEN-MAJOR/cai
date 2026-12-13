<script setup lang="ts">
import { Check, Copy, Link2, LoaderCircle, Share2, Trash2, X } from "@lucide/vue";
import { nextTick, ref, toRef, watch } from "vue";
import { useModalFocus } from "../composables/useModalFocus";
import {
  createConversationShare,
  fetchConversationShareStatus,
  revokeConversationShare,
  type ConversationShareStatus
} from "../services/api";
import "./share-dialog.scss";

const props = defineProps<{
  open: boolean;
  conversationId: string | null;
  title?: string;
}>();
const emit = defineEmits<{ close: [] }>();

const dialog = ref<HTMLElement | null>(null);
const linkInput = ref<HTMLInputElement | null>(null);
const primaryButton = ref<HTMLButtonElement | null>(null);
const status = ref<ConversationShareStatus | null>(null);
const expiration = ref<"1" | "7" | "30" | "never">("7");
const link = ref("");
const notice = ref("");
const error = ref("");
const isLoading = ref(false);
const isBusy = ref(false);
const isCopied = ref(false);
const confirmRevoke = ref(false);
let copyTimer: ReturnType<typeof setTimeout> | undefined;

useModalFocus(toRef(props, "open"), dialog, undefined, primaryButton);

function resetState() {
  status.value = null;
  link.value = "";
  notice.value = "";
  error.value = "";
  isLoading.value = false;
  isBusy.value = false;
  isCopied.value = false;
  confirmRevoke.value = false;
  expiration.value = "7";
  if (copyTimer) clearTimeout(copyTimer);
  copyTimer = undefined;
}

function formatDate(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ""
    : new Intl.DateTimeFormat("zh-CN", {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit"
      }).format(date);
}

async function loadStatus() {
  if (!props.conversationId) return;
  isLoading.value = true;
  error.value = "";
  try {
    status.value = await fetchConversationShareStatus(props.conversationId);
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : "读取分享状态失败。";
  } finally {
    isLoading.value = false;
  }
}

async function createLink() {
  if (!props.conversationId || isBusy.value) return;
  isBusy.value = true;
  error.value = "";
  notice.value = "";
  confirmRevoke.value = false;
  try {
    const created = await createConversationShare(
      props.conversationId,
      expiration.value === "never" ? null : Number(expiration.value)
    );
    link.value = created.url;
    status.value = { active: true, createdAt: created.createdAt, expiresAt: created.expiresAt };
    notice.value = "分享链接已创建，链接仅在本次显示。";
    await nextTick();
    linkInput.value?.select();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : "创建分享链接失败。";
  } finally {
    isBusy.value = false;
  }
}

async function copyLink() {
  if (!link.value) return;
  try {
    await navigator.clipboard.writeText(link.value);
    isCopied.value = true;
    if (copyTimer) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => (isCopied.value = false), 1_800);
  } catch {
    linkInput.value?.select();
    error.value = "复制失败，请手动复制链接。";
  }
}

async function revokeShare() {
  if (!props.conversationId || isBusy.value) return;
  isBusy.value = true;
  error.value = "";
  notice.value = "";
  try {
    await revokeConversationShare(props.conversationId);
    status.value = { active: false, createdAt: null, expiresAt: null };
    link.value = "";
    confirmRevoke.value = false;
    notice.value = "分享已关闭，旧链接已立即失效。";
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : "关闭分享失败。";
  } finally {
    isBusy.value = false;
  }
}

watch(
  [() => props.open, () => props.conversationId],
  ([open]) => {
    if (!open) {
      resetState();
      return;
    }
    resetState();
    void loadStatus();
  },
  { immediate: true }
);

watch(
  () => props.open,
  (open) => {
    if (!open && copyTimer) {
      clearTimeout(copyTimer);
      copyTimer = undefined;
    }
  }
);
</script>

<template>
  <Transition name="share-dialog">
    <div v-if="open" class="share-overlay" @click.self="emit('close')">
      <section ref="dialog" class="share-dialog" role="dialog" aria-modal="true" aria-labelledby="share-dialog-title">
        <header>
          <span class="share-dialog-icon"><Share2 :size="18" /></span>
          <div>
            <p>SHARE CONVERSATION</p>
            <h2 id="share-dialog-title">分享对话</h2>
          </div>
          <button type="button" aria-label="关闭分享设置" @click="emit('close')"><X :size="18" /></button>
        </header>

        <p class="share-dialog-intro">
          将<strong>{{ title || "当前对话" }}</strong
          >以只读方式分享给他人，访客无需登录即可查看。
        </p>

        <div v-if="isLoading" class="share-loading" role="status">
          <LoaderCircle class="spin" :size="16" />
          正在读取分享状态
        </div>

        <template v-else>
          <div class="share-status" :class="{ active: status?.active }">
            <Link2 :size="17" aria-hidden="true" />
            <div>
              <strong>{{ status?.active ? "分享链接已开启" : "当前未分享" }}</strong>
              <small v-if="status?.active">
                {{ status.expiresAt ? `有效期至 ${formatDate(status.expiresAt)}` : "长期有效，可随时关闭" }}
              </small>
              <small v-else>创建后获得链接的人可以只读查看当前对话</small>
            </div>
          </div>

          <label class="share-expiry">
            <span>链接有效期</span>
            <select v-model="expiration" :disabled="isBusy">
              <option value="1">1 天</option>
              <option value="7">7 天</option>
              <option value="30">30 天</option>
              <option value="never">长期有效</option>
            </select>
          </label>

          <div v-if="link" class="share-link-row">
            <input
              ref="linkInput"
              :value="link"
              readonly
              aria-label="分享链接"
              @focus="($event.target as HTMLInputElement).select()"
            />
            <button type="button" :aria-label="isCopied ? '已复制' : '复制分享链接'" @click="copyLink">
              <Check v-if="isCopied" :size="15" /><Copy v-else :size="15" />
              {{ isCopied ? "已复制" : "复制" }}
            </button>
          </div>

          <p v-if="notice" class="share-notice" role="status">{{ notice }}</p>
          <p v-if="error" class="share-error" role="alert">{{ error }}</p>

          <div v-if="confirmRevoke" class="share-confirm">
            <span>确认关闭分享？旧链接将立即失效。</span>
            <button type="button" :disabled="isBusy" @click="confirmRevoke = false">取消</button>
            <button type="button" class="danger" :disabled="isBusy" @click="revokeShare">确认关闭</button>
          </div>
          <div v-else class="share-actions">
            <button ref="primaryButton" type="button" class="share-primary" :disabled="isBusy" @click="createLink">
              <LoaderCircle v-if="isBusy" class="spin" :size="15" /><Link2 v-else :size="15" />
              {{ status?.active ? "重新生成链接" : "创建分享链接" }}
            </button>
            <button
              v-if="status?.active"
              type="button"
              class="share-danger"
              :disabled="isBusy"
              @click="confirmRevoke = true"
            >
              <Trash2 :size="15" />关闭分享
            </button>
          </div>

          <p class="share-note">出于安全考虑，分享链接仅在创建时显示；重新生成后旧链接会立即失效。</p>
        </template>
      </section>
    </div>
  </Transition>
</template>
