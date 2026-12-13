<script setup lang="ts">
import type { AttachmentSummary } from "@cai/shared";
import { onBeforeUnmount, ref, watch } from "vue";
import { fetchAttachmentBlob } from "../services/api";

const props = defineProps<{ attachment: AttachmentSummary }>();

const url = ref("");
let objectUrl = "";

function revoke() {
  if (!objectUrl) return;
  URL.revokeObjectURL(objectUrl);
  objectUrl = "";
}

async function load() {
  revoke();
  url.value = "";
  try {
    const blob = await fetchAttachmentBlob(props.attachment.id);
    objectUrl = URL.createObjectURL(blob);
    url.value = objectUrl;
  } catch {
    url.value = "";
  }
}

watch(() => props.attachment.id, load, { immediate: true });
onBeforeUnmount(revoke);
</script>

<template>
  <img v-if="url" class="attachment-image" :src="url" :alt="attachment.name" loading="lazy" />
</template>
