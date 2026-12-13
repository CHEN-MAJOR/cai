<script setup lang="ts">
import { ArrowLeft, Bot, Link2, LoaderCircle, MessageSquareText, RefreshCw, UserRound } from "@lucide/vue";
import { computed, defineAsyncComponent, onBeforeUnmount, ref, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
const MarkdownContent = defineAsyncComponent(() => import("../components/MarkdownContent.vue"));
import AttachmentPreview from "../components/AttachmentPreview.vue";
import { fetchSharedConversation, type SharedConversationPayload } from "../services/api";
import "./shared-conversation.scss";

const route = useRoute();
const token = computed(() => String(route.params.token ?? ""));
const payload = ref<SharedConversationPayload | null>(null);
const isLoading = ref(true);
const error = ref("");
let previousTitle = "";

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ""
    : new Intl.DateTimeFormat("zh-CN", {
        year: "numeric",
        month: "long",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit"
      }).format(date);
}

function roleLabel(role: string) {
  if (role === "user") return "用户";
  if (role === "system") return "系统";
  return "CAI";
}

function roleIcon(role: string) {
  if (role === "user") return UserRound;
  if (role === "system") return MessageSquareText;
  return Bot;
}

async function loadShare() {
  if (!token.value) {
    error.value = "分享链接无效。";
    isLoading.value = false;
    return;
  }
  isLoading.value = true;
  error.value = "";
  try {
    payload.value = await fetchSharedConversation(token.value);
    if (!previousTitle) previousTitle = document.title;
    document.title = `${payload.value.share.title || "分享对话"} · CAI`;
  } catch (reason) {
    payload.value = null;
    error.value = reason instanceof Error ? reason.message : "分享链接不存在或已失效。";
  } finally {
    isLoading.value = false;
  }
}

watch(token, () => void loadShare(), { immediate: true });

onBeforeUnmount(() => {
  if (previousTitle) document.title = previousTitle;
});
</script>

<template>
  <main class="shared-page">
    <header class="shared-topbar">
      <RouterLink to="/" class="shared-brand" aria-label="返回 CAI 首页">
        <span class="shared-brand-mark" aria-hidden="true">C</span>
        <span><strong>CAI</strong><small>SHARED CONVERSATION</small></span>
      </RouterLink>
      <span class="shared-badge"><Link2 :size="13" />只读分享</span>
    </header>

    <div class="shared-shell">
      <div v-if="isLoading" class="shared-state" role="status">
        <LoaderCircle class="spin" :size="22" />
        <strong>正在加载分享内容</strong>
        <p>请稍候，对话即将呈现。</p>
      </div>

      <div v-else-if="error" class="shared-state shared-state-error" role="alert">
        <span class="shared-state-icon"><Link2 :size="22" /></span>
        <strong>无法打开分享</strong>
        <p>{{ error }}</p>
        <button type="button" @click="loadShare"><RefreshCw :size="15" />重试</button>
      </div>

      <article v-else-if="payload" class="shared-article">
        <header class="shared-article-header">
          <div>
            <p>SHARED CONVERSATION</p>
            <h1>{{ payload.share.title || "未命名对话" }}</h1>
            <small>
              分享于 {{ formatDate(payload.share.createdAt) }}
              <span v-if="payload.share.expiresAt"> · 有效期至 {{ formatDate(payload.share.expiresAt) }}</span>
            </small>
          </div>
          <span class="shared-count">{{ payload.messages.length }} 条消息</span>
        </header>

        <div class="shared-messages">
          <section
            v-for="(message, index) in payload.messages"
            :key="`${message.createdAt}-${index}`"
            class="shared-message"
            :class="message.role"
          >
            <div class="shared-message-meta">
              <span class="shared-message-avatar" aria-hidden="true"
                ><component :is="roleIcon(message.role)" :size="15"
              /></span>
              <strong>{{ roleLabel(message.role) }}</strong>
              <time :datetime="message.createdAt">{{ formatDate(message.createdAt) }}</time>
            </div>
            <div class="shared-message-bubble">
              <MarkdownContent v-if="message.role === 'assistant'" :content="message.content" />
              <p v-else>{{ message.content }}</p>

              <div v-if="message.attachments.length" class="shared-attachments">
                <span
                  v-for="file in message.attachments"
                  :key="file.id"
                  :class="{ 'is-image': file.mimeType.startsWith('image/') }"
                >
                  <AttachmentPreview
                    v-if="file.mimeType.startsWith('image/')"
                    :attachment="file"
                    :share-token="token"
                  />
                  {{ file.name }}
                </span>
              </div>

              <details v-if="message.citations.length || message.webCitations.length" class="shared-citations">
                <summary>引用来源 {{ message.citations.length + message.webCitations.length }}</summary>
                <ul>
                  <li v-for="citation in message.citations" :key="`k-${citation.documentId}-${citation.index}`">
                    知识库：{{ citation.documentName }}
                  </li>
                  <li v-for="citation in message.webCitations" :key="`w-${citation.url}`">
                    <a :href="citation.url" target="_blank" rel="noopener noreferrer">{{
                      citation.title || citation.url
                    }}</a>
                  </li>
                </ul>
              </details>
            </div>
          </section>
        </div>

        <footer class="shared-footer">
          <RouterLink to="/"><ArrowLeft :size="14" />返回 CAI</RouterLink>
          <span>本页面为只读分享内容，访客无法继续对话或查看账户信息。</span>
        </footer>
      </article>
    </div>
  </main>
</template>
