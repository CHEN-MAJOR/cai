<script setup lang="ts">
import type { KnowledgeBaseDetail, KnowledgeBaseSummary, KnowledgeDocumentSummary } from "@cai/shared";
import { BookOpen, Check, FileText, LoaderCircle, Plus, RefreshCw, Trash2, Upload, X } from "@lucide/vue";
import { onBeforeUnmount, ref, toRef, watch } from "vue";
import { useModalFocus } from "../composables/useModalFocus";
import {
  createKnowledgeBase,
  createKnowledgeText,
  deleteKnowledgeBase,
  deleteKnowledgeDocument,
  fetchKnowledgeBase,
  reindexKnowledgeBase,
  uploadKnowledgeDocument
} from "../services/api";
import "./knowledge-library.scss";

const props = defineProps<{
  open: boolean;
  knowledgeBases: KnowledgeBaseSummary[];
  selectedId: string | null;
}>();
const emit = defineEmits<{ close: []; select: [id: string | null]; changed: [] }>();

const dialog = ref<HTMLElement | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const activeBaseId = ref<string | null>(null);
const detail = ref<KnowledgeBaseDetail | null>(null);
const loadingDetail = ref(false);
const showCreate = ref(false);
const showText = ref(false);
const isUploading = ref(false);
const isReindexing = ref(false);
const error = ref("");
const newBaseName = ref("");
const newBaseDescription = ref("");
const textName = ref("");
const textContent = ref("");
let pollTimer: ReturnType<typeof setInterval> | null = null;

useModalFocus(toRef(props, "open"), dialog);

watch(
  () => props.open,
  async (open) => {
    if (!open) {
      stopPolling();
      return;
    }
    error.value = "";
    showCreate.value = false;
    showText.value = false;
    if (props.selectedId) {
      await openBase(props.selectedId, false);
    } else if (props.knowledgeBases[0]) {
      activeBaseId.value = props.knowledgeBases[0].id;
      await loadDetail(props.knowledgeBases[0].id);
    } else {
      activeBaseId.value = null;
      detail.value = null;
    }
  }
);

onBeforeUnmount(stopPolling);

async function loadDetail(id: string) {
  loadingDetail.value = true;
  error.value = "";
  try {
    detail.value = await fetchKnowledgeBase(id);
    syncPolling();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : "知识库加载失败。";
  } finally {
    loadingDetail.value = false;
  }
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function syncPolling() {
  const hasPending = Boolean(
    detail.value?.embeddingEnabled && detail.value.documents.some((document) => document.status === "PROCESSING")
  );
  if (!hasPending) {
    stopPolling();
    return;
  }
  if (pollTimer) return;
  pollTimer = setInterval(async () => {
    if (!props.open || !activeBaseId.value) {
      stopPolling();
      return;
    }
    try {
      const next = await fetchKnowledgeBase(activeBaseId.value);
      detail.value = next;
      if (!next.documents.some((document) => document.status === "PROCESSING")) {
        stopPolling();
        emit("changed");
      }
    } catch {
      stopPolling();
    }
  }, 2_500);
}

function documentStatusLabel(status: KnowledgeDocumentSummary["status"]) {
  if (status === "PROCESSING") return "向量化中";
  if (status === "FAILED") return "索引失败";
  return "已就绪";
}

async function openBase(id: string, select = true) {
  activeBaseId.value = id;
  if (select) emit("select", id);
  await loadDetail(id);
}

async function createBase() {
  const name = newBaseName.value.trim();
  if (!name) return;
  error.value = "";
  try {
    const base = await createKnowledgeBase({
      name,
      description: newBaseDescription.value.trim() || undefined
    });
    newBaseName.value = "";
    newBaseDescription.value = "";
    showCreate.value = false;
    emit("changed");
    await openBase(base.id);
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : "创建知识库失败。";
  }
}

async function removeBase(base: KnowledgeBaseSummary) {
  if (!window.confirm(`删除知识库“${base.name}”及其全部文档？`)) return;
  error.value = "";
  try {
    await deleteKnowledgeBase(base.id);
    if (activeBaseId.value === base.id) {
      activeBaseId.value = null;
      detail.value = null;
    }
    if (props.selectedId === base.id) emit("select", null);
    emit("changed");
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : "删除知识库失败。";
  }
}

async function uploadFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file || !activeBaseId.value || isUploading.value) return;
  isUploading.value = true;
  error.value = "";
  try {
    await uploadKnowledgeDocument(activeBaseId.value, file);
    await loadDetail(activeBaseId.value);
    emit("changed");
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : "上传文档失败。";
  } finally {
    isUploading.value = false;
  }
}

async function addText() {
  const name = textName.value.trim();
  const content = textContent.value.trim();
  if (!name || !content || !activeBaseId.value) return;
  error.value = "";
  try {
    await createKnowledgeText(activeBaseId.value, { name, content });
    textName.value = "";
    textContent.value = "";
    showText.value = false;
    await loadDetail(activeBaseId.value);
    emit("changed");
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : "添加文本失败。";
  }
}

async function removeDocument(document: KnowledgeDocumentSummary) {
  if (!activeBaseId.value || !window.confirm(`删除文档“${document.name}”？`)) return;
  error.value = "";
  try {
    await deleteKnowledgeDocument(activeBaseId.value, document.id);
    await loadDetail(activeBaseId.value);
    emit("changed");
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : "删除文档失败。";
  }
}

async function reindexBase() {
  if (!activeBaseId.value || isReindexing.value) return;
  isReindexing.value = true;
  error.value = "";
  try {
    await reindexKnowledgeBase(activeBaseId.value);
    await loadDetail(activeBaseId.value);
    emit("changed");
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : "重建语义索引失败。";
  } finally {
    isReindexing.value = false;
  }
}

function formatSize(size: number) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.ceil(size / 1024)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}
</script>

<template>
  <Transition name="knowledge-fade">
    <div v-if="open" class="knowledge-backdrop" @click.self="emit('close')">
      <aside ref="dialog" class="knowledge-library" role="dialog" aria-modal="true" aria-labelledby="knowledge-title">
        <header class="knowledge-header">
          <span class="knowledge-header-icon"><BookOpen :size="18" /></span>
          <div>
            <p>KNOWLEDGE BASE</p>
            <h2 id="knowledge-title">知识库</h2>
          </div>
          <button
            class="knowledge-icon-button"
            type="button"
            title="刷新"
            @click="activeBaseId && loadDetail(activeBaseId)"
          >
            <RefreshCw :size="17" />
          </button>
          <button class="knowledge-icon-button" type="button" title="关闭" @click="emit('close')">
            <X :size="18" />
          </button>
        </header>

        <div class="knowledge-body">
          <div class="knowledge-topbar">
            <button
              class="knowledge-use-none"
              :class="{ active: !selectedId }"
              type="button"
              @click="emit('select', null)"
            >
              不使用知识库
            </button>
            <button class="knowledge-new" type="button" @click="showCreate = !showCreate">
              <Plus :size="14" />新建知识库
            </button>
          </div>

          <form v-if="showCreate" class="knowledge-create" @submit.prevent="createBase">
            <input v-model="newBaseName" maxlength="120" placeholder="知识库名称，例如：公司制度" autofocus />
            <input v-model="newBaseDescription" maxlength="500" placeholder="说明（可选）" />
            <div>
              <button type="submit" :disabled="!newBaseName.trim()">创建</button
              ><button type="button" @click="showCreate = false">取消</button>
            </div>
          </form>

          <p v-if="error" class="knowledge-error">{{ error }}</p>

          <div class="knowledge-layout">
            <div class="knowledge-list">
              <div v-if="!knowledgeBases.length" class="knowledge-empty">
                <BookOpen :size="22" /><span>还没有知识库</span><small>创建后上传资料，让 CAI 基于资料回答</small>
              </div>
              <button
                v-for="base in knowledgeBases"
                :key="base.id"
                class="knowledge-card"
                :class="{ active: activeBaseId === base.id, selected: selectedId === base.id }"
                type="button"
                @click="openBase(base.id)"
              >
                <span class="knowledge-card-icon"><BookOpen :size="15" /></span>
                <span class="knowledge-card-copy"
                  ><strong>{{ base.name }}</strong
                  ><small>{{ base.documentCount }} 个文档 · {{ base.chunkCount }} 个片段</small></span
                >
                <Check v-if="selectedId === base.id" :size="14" />
              </button>
            </div>

            <div class="knowledge-detail">
              <div v-if="!activeBaseId" class="knowledge-detail-empty">
                <BookOpen :size="26" />
                <p>选择一个知识库查看文档</p>
              </div>
              <div v-else-if="loadingDetail" class="knowledge-loading">
                <LoaderCircle class="spin" :size="20" />加载中
              </div>
              <template v-else-if="detail">
                <div class="knowledge-detail-head">
                  <div>
                    <h3>{{ detail.name }}</h3>
                    <p>{{ detail.description || "未填写说明" }}</p>
                    <div class="knowledge-index-row">
                      <span class="knowledge-mode" :class="{ semantic: detail.embeddingEnabled }">{{
                        detail.embeddingEnabled ? "语义检索" : "关键词检索"
                      }}</span><small v-if="detail.embeddingEnabled"
                        >{{ detail.embeddedChunkCount }}/{{ detail.chunkCount }} 片段已向量化</small
                      ><small v-else>未配置 Embedding</small>
                    </div>
                  </div>
                  <button type="button" title="删除知识库" @click="removeBase(detail)"><Trash2 :size="15" /></button>
                </div>
                <div class="knowledge-actions">
                  <button type="button" :disabled="isUploading" @click="fileInput?.click()">
                    <LoaderCircle v-if="isUploading" class="spin" :size="14" /><Upload v-else :size="14" />{{
                      isUploading ? "解析中" : "上传文件"
                    }}
                  </button>
                  <button type="button" @click="showText = !showText"><Plus :size="14" />添加文本</button>
                  <button v-if="detail.embeddingEnabled" type="button" :disabled="isReindexing" @click="reindexBase">
                    <LoaderCircle v-if="isReindexing" class="spin" :size="14" /><RefreshCw v-else :size="14" />{{
                      isReindexing ? "重建中" : "重建语义索引"
                    }}
                  </button>
                  <input
                    ref="fileInput"
                    class="visually-hidden"
                    type="file"
                    accept=".txt,.md,.csv,.json,.log,.pdf,.docx,.xlsx"
                    @change="uploadFile"
                  />
                </div>
                <form v-if="showText" class="knowledge-text-form" @submit.prevent="addText">
                  <input v-model="textName" maxlength="191" placeholder="文本标题" />
                  <textarea v-model="textContent" rows="5" maxlength="500000" placeholder="粘贴需要让 CAI 参考的内容" />
                  <div>
                    <button type="submit" :disabled="!textName.trim() || !textContent.trim()">保存文本</button
                    ><button type="button" @click="showText = false">取消</button>
                  </div>
                </form>
                <div class="knowledge-docs">
                  <p v-if="!detail.documents.length" class="knowledge-docs-empty">还没有文档，先上传一份资料吧。</p>
                  <div v-for="document in detail.documents" :key="document.id" class="knowledge-doc">
                    <FileText :size="15" />
                    <div>
                      <strong>{{ document.name }}</strong><small
                        >{{ formatSize(document.size) }} · {{ document.chunkCount }} 个片段
                        <em class="knowledge-doc-status" :class="document.status.toLowerCase()">{{
                          documentStatusLabel(document.status)
                        }}</em></small
                      >
                    </div>
                    <button type="button" title="删除文档" @click="removeDocument(document)">
                      <Trash2 :size="14" />
                    </button>
                  </div>
                </div>
              </template>
            </div>
          </div>
        </div>
      </aside>
    </div>
  </Transition>
</template>
