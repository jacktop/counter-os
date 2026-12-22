import { computed, ref } from 'vue';

export const OFFLINE_MESSAGE = '网络已断开，暂时无法收银，请检查网络';
export const RECOVERED_MESSAGE = '网络已恢复';
export const OFFLINE_CODE = 50010;
export const HEARTBEAT_INTERVAL_MS = 5000;
export const FAIL_THRESHOLD = 3;
export const TERMINAL_KEY = 'counteros.terminal_id';

const offline = ref(false);
const failCount = ref(0);
const recoveredNotice = ref(false);
const localMenuVersion = ref(null);
const terminalId = ref(null);

let timer = null;
let recoverHandler = null;

export function isOffline() {
  return offline.value === true;
}

export function getFailCount() {
  return failCount.value;
}

export function getLocalMenuVersion() {
  return localMenuVersion.value;
}

export function setLocalMenuVersion(version) {
  localMenuVersion.value = version == null ? null : Number(version);
}

export function consumeRecoveredNotice() {
  const value = recoveredNotice.value;
  recoveredNotice.value = false;
  return value;
}

export function isHeartbeatRequest(path) {
  const clean = String(path || '').split('?')[0];
  return /\/api\/v1\/terminals\/\d+\/heartbeat$/.test(clean);
}

export function assertCashierWrite(method, path) {
  const verb = String(method || 'GET').toUpperCase();
  if (verb === 'GET' || verb === 'HEAD' || verb === 'OPTIONS') {
    return;
  }
  if (isHeartbeatRequest(path)) {
    return;
  }
  if (!offline.value) {
    return;
  }
  const err = new Error('网络已断开');
  err.code = OFFLINE_CODE;
  err.status = 0;
  throw err;
}

export function noteHeartbeatFailure() {
  failCount.value += 1;
  if (failCount.value >= FAIL_THRESHOLD) {
    offline.value = true;
    recoveredNotice.value = false;
  }
}

export function noteHeartbeatSuccess() {
  const wasOffline = offline.value;
  failCount.value = 0;
  if (!wasOffline) {
    return false;
  }
  offline.value = false;
  recoveredNotice.value = true;
  if (typeof recoverHandler === 'function') {
    Promise.resolve(recoverHandler()).catch(() => {});
  }
  return true;
}

export async function recheckMenuVersion(pullFull) {
  const data = await pullFull();
  const next = data && data.version != null ? Number(data.version) : null;
  const prev = localMenuVersion.value;
  const refreshed = prev == null || next == null || Number(prev) !== Number(next);
  if (next != null) {
    localMenuVersion.value = next;
  }
  return { refreshed, data, previous: prev };
}

export function setRecoverHandler(handler) {
  recoverHandler = handler;
}

export function setTerminalId(id) {
  terminalId.value = id ? Number(id) : null;
  if (terminalId.value) {
    localStorage.setItem(TERMINAL_KEY, String(terminalId.value));
  }
}

export function readStoredTerminalId() {
  const raw = Number(localStorage.getItem(TERMINAL_KEY) || 0);
  terminalId.value = raw || null;
  return terminalId.value;
}

export function stopHeartbeatLoop() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

export function startHeartbeatLoop(sendHeartbeat, intervalMs = HEARTBEAT_INTERVAL_MS) {
  stopHeartbeatLoop();
  const tick = async () => {
    try {
      await sendHeartbeat();
      noteHeartbeatSuccess();
    } catch (_err) {
      noteHeartbeatFailure();
    }
  };
  tick();
  timer = setInterval(tick, intervalMs);
}

export function resetConnectivityForTest() {
  stopHeartbeatLoop();
  offline.value = false;
  failCount.value = 0;
  recoveredNotice.value = false;
  localMenuVersion.value = null;
  recoverHandler = null;
}

export function useConnectivity() {
  return {
    offline,
    failCount,
    recoveredNotice,
    terminalId,
    cashierLocked: computed(() => offline.value === true),
    offlineMessage: OFFLINE_MESSAGE,
    recoveredMessage: RECOVERED_MESSAGE,
    startHeartbeatLoop,
    stopHeartbeatLoop,
    setTerminalId,
    readStoredTerminalId,
    setRecoverHandler,
    setLocalMenuVersion,
    recheckMenuVersion
  };
}
