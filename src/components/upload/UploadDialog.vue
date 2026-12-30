<script setup lang="ts">
import {ref} from 'vue';
import Placeholder from '../skeleton/Placeholder.vue';
import Dialog from '../Dialog.vue';
import UploadForm from './UploadForm.vue';
import type {DriveApi} from '../../drive/api.ts';
import type {Node} from '../../drive/protocol.ts';
import type {TransferStore} from '../../transfer/store.ts';
import type {Upload} from '../../transfer/protocol.ts';

const props = defineProps<{ drive: DriveApi; store: TransferStore; fixed?: Node; repeat?: Upload; reading?: boolean }>();
const emit = defineEmits<{ close: [] }>();
const visible = ref(true);
const form = ref<InstanceType<typeof UploadForm>>();
</script>

<template>
  <Dialog v-model="visible" close-on-click-modal :title="repeat ? '重新上传' : '上传文件'" :reading="!!reading" :confirm-disabled="!form?.ready"
          @confirm="form?.submit()" @close="emit('close')">
    <Placeholder v-if="reading" :lines="3"/>
    <UploadForm v-else ref="form" :drive="props.drive" :store="store" :fixed="fixed" :repeat="repeat" in-dialog @done="visible=false"/>
  </Dialog>
</template>

<style scoped>
.upload-fields {
  display: grid;
  gap: 16px;
}
</style>
