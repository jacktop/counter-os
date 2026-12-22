function shouldIgnorePush(localVersion, incoming) {
  if (!incoming || incoming.type !== 'menu_changed') {
    return true;
  }
  if (localVersion == null) {
    return false;
  }
  return Number(incoming.version) <= Number(localVersion);
}

function enterOrdering(fetchResult) {
  if (!fetchResult || fetchResult.ok !== true || !fetchResult.data) {
    return { allowed: false, menu: null, reason: '菜单拉取失败，已阻止进入点餐界面' };
  }
  return { allowed: true, menu: fetchResult.data, reason: null };
}

function needsRefresh(localVersion, remoteVersion) {
  if (localVersion == null) return true;
  return Number(remoteVersion) > Number(localVersion);
}

module.exports = {
  shouldIgnorePush,
  enterOrdering,
  needsRefresh
};
