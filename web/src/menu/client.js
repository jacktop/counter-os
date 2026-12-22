export function shouldIgnorePush(localVersion, incoming) {
  if (!incoming || incoming.type !== 'menu_changed') return true;
  if (localVersion == null) return false;
  return Number(incoming.version) <= Number(localVersion);
}

export function enterOrdering(fetchOk, data) {
  if (!fetchOk || !data) {
    return { allowed: false, menu: null };
  }
  return { allowed: true, menu: data };
}

export function wsUrl(token, storeId) {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const params = new URLSearchParams({ token, store_id: String(storeId) });
  return `${proto}://${location.host}/ws?${params.toString()}`;
}
