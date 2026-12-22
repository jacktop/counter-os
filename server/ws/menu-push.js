const { WebSocketServer } = require('ws');
const { verifyToken, isRevoked } = require('../utils/jwt');
const logger = require('../utils/logger');

const rooms = new Map();
let wss = null;
let pushDisabled = false;

function roomKey(storeId) {
  return String(storeId);
}

function addClient(storeId, socket) {
  const key = roomKey(storeId);
  if (!rooms.has(key)) {
    rooms.set(key, new Set());
  }
  rooms.get(key).add(socket);
  socket.storeId = Number(storeId);
}

function removeClient(socket) {
  if (socket.storeId == null) return;
  const set = rooms.get(roomKey(socket.storeId));
  if (!set) return;
  set.delete(socket);
  if (set.size === 0) {
    rooms.delete(roomKey(socket.storeId));
  }
}

async function resolveUser(pool, token) {
  const payload = verifyToken(token);
  if (isRevoked(payload)) {
    return null;
  }
  const userId = Number(payload.sub);
  const { rows } = await pool.query(
    `SELECT id, username, role, store_id, status FROM users WHERE id = $1`,
    [userId]
  );
  const user = rows[0];
  if (!user || user.status !== 'ACTIVE') {
    return null;
  }
  return user;
}

function attachMenuPush(server, pool) {
  wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', async (socket, req) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const token = url.searchParams.get('token');
      if (!token) {
        socket.close(4001, 'unauthenticated');
        return;
      }
      const user = await resolveUser(pool, token);
      if (!user) {
        socket.close(4001, 'unauthenticated');
        return;
      }
      let storeId = user.store_id;
      if (user.role === 'OWNER') {
        const requested = Number(url.searchParams.get('store_id'));
        if (!Number.isInteger(requested) || requested <= 0) {
          socket.close(4003, 'store_required');
          return;
        }
        storeId = requested;
      }
      if (!storeId || !['OWNER', 'MANAGER', 'CASHIER', 'WAITER'].includes(user.role)) {
        socket.close(4003, 'forbidden');
        return;
      }
      if (user.role !== 'OWNER' && Number(user.store_id) !== Number(storeId)) {
        socket.close(4003, 'forbidden');
        return;
      }
      addClient(storeId, socket);
      socket.on('close', () => removeClient(socket));
      socket.on('error', () => removeClient(socket));
    } catch (_err) {
      try {
        socket.close(4001, 'unauthenticated');
      } catch (_closeErr) {
        // ignore
      }
    }
  });
  return wss;
}

function broadcastMenuChanged(storeId, version) {
  if (pushDisabled) {
    throw new Error('push channel unavailable');
  }
  const payload = JSON.stringify({
    type: 'menu_changed',
    store_id: Number(storeId),
    version: Number(version)
  });
  const set = rooms.get(roomKey(storeId));
  if (!set) return 0;
  let sent = 0;
  for (const socket of set) {
    if (socket.readyState === 1) {
      socket.send(payload);
      sent += 1;
    }
  }
  return sent;
}

function publishMenuChanged(changes) {
  const list = Array.isArray(changes) ? changes : [changes];
  for (const change of list) {
    if (!change) continue;
    try {
      broadcastMenuChanged(change.store_id, change.version);
    } catch (err) {
      logger.warn(
        { err: { message: err.message }, store_id: change.store_id, version: change.version },
        '菜单变更推送失败，变更已提交'
      );
    }
  }
}

function setPushDisabled(disabled) {
  pushDisabled = Boolean(disabled);
}

function closeMenuPush() {
  if (wss) {
    wss.close();
    wss = null;
  }
  rooms.clear();
}

function resetMenuPushState() {
  rooms.clear();
  pushDisabled = false;
}

module.exports = {
  attachMenuPush,
  broadcastMenuChanged,
  publishMenuChanged,
  setPushDisabled,
  closeMenuPush,
  resetMenuPushState
};
