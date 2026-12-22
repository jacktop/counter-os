<template>
  <span class="scanner-hook" aria-hidden="true"></span>
</template>

<script setup>
import { onMounted, onUnmounted } from 'vue';
import { classifyScan } from '../scanner-detect';

const emit = defineEmits(['scan', 'manual']);

const chars = [];
const intervalsMs = [];
let lastAt = 0;

function reset() {
  chars.length = 0;
  intervalsMs.length = 0;
  lastAt = 0;
}

function onKeydown(event) {
  if (event.key === 'Shift' || event.key === 'Control' || event.key === 'Alt' || event.key === 'Meta') {
    return;
  }
  const now = Date.now();
  if (event.key === 'Enter') {
    const result = classifyScan({
      chars: [...chars],
      intervalsMs: [...intervalsMs],
      endedWithEnter: true
    });
    if (result.kind === 'scan') {
      event.preventDefault();
      event.stopPropagation();
      emit('scan', result.value);
    } else if (result.value) {
      emit('manual', result.value);
    }
    reset();
    return;
  }
  if (event.key.length !== 1) {
    return;
  }
  if (lastAt) {
    intervalsMs.push(now - lastAt);
  }
  chars.push(event.key);
  lastAt = now;
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown, true);
});

onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown, true);
});
</script>
