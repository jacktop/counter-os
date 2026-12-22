import { defineStore } from 'pinia';
import { api, clearSession, getStoredUser, getToken, setSession } from '../api/http';

export const useAuthStore = defineStore('auth', {
  state: () => ({
    token: getToken(),
    user: getStoredUser()
  }),
  getters: {
    isLoggedIn: (state) => Boolean(state.token && state.user),
    role: (state) => state.user?.role || null
  },
  actions: {
    landingPath() {
      const role = this.user?.role;
      if (role === 'OWNER') return '/users';
      if (role === 'MEMBER_OWNER') return '/members';
      return '/board';
    },
    async login(username, password) {
      const res = await api('/api/v1/auth/login', {
        method: 'POST',
        body: { username, password }
      });
      const user = {
        id: res.data.id,
        username: res.data.username,
        display_name: res.data.display_name,
        role: res.data.role,
        store_id: res.data.store_id
      };
      this.token = res.data.token;
      this.user = user;
      setSession(this.token, user);
      return user;
    },
    async logout() {
      try {
        if (this.token) {
          await api('/api/v1/auth/logout', { method: 'POST', body: {} });
        }
      } catch (_err) {
        // 客户端仍清除本地会话
      }
      this.token = '';
      this.user = null;
      clearSession();
    },
    async refreshMe() {
      if (!this.token) return null;
      const res = await api('/api/v1/auth/me');
      this.user = { ...this.user, ...res.data };
      setSession(this.token, this.user);
      return this.user;
    }
  }
});
