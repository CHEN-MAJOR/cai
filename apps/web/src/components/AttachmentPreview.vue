<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from "vue";
import { fetchAttachmentBlob, fetchSharedAttachmentBlob } from "../services/api";

const props = defineProps<{
  attachment: { id: string; name: string };
  shareToken?: string;
}>();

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
    const blob = props.shareToken
      ? await fetchSharedAttachmentBlob(props.shareToken, props.attachment.id)
      : await fetchAttachmentBlob(props.attachment.id);
    objectUrl = URL.createObjectURL(blob);
    url.value = objectUrl;
  } catch {
    url.value = "";
  }
}

watch(() => [props.attachment.id, props.shareToken], load, { immediate: true });
onBeforeUnmount(revoke);
</script>

<template>
  <img v-if="url" class="attachment-image" :src="url" :alt="attachment.name" loading="lazy" />
</template>
