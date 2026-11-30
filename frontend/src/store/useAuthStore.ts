import { create } from "zustand";
import { api, UserSession } from "@/lib/api";
import { useCartStore } from "./useCartStore";

export type RoleType = "customer" | "pharmacy" | "delivery" | "admin";

interface AuthState {
  user: UserSession | null;
  activeRole: RoleType;
  isLoading: boolean;
  isSessionRestoring: boolean;
  error: string | null;

  // Actions
  fetchSession: () => Promise<void>;
  switchRole: (role: RoleType) => Promise<void>;
  setActiveRole: (role: RoleType) => void;
  login: (email: string, password?: string) => Promise<void>;
  logout: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  activeRole: "customer",
  isLoading: false,
  isSessionRestoring: true,
  error: null,

  fetchSession: async () => {
    try {
      set({ isLoading: true, isSessionRestoring: true, error: null });
      const res = await api.auth.getSession();
      if (res.authenticated && res.user) {
        set({ user: res.user, activeRole: res.user.active_role || res.user.role });
      } else {
        set({ user: null });
        if (typeof window !== "undefined") {
          localStorage.removeItem("mediapp_token");
        }
      }
    } catch {
      // Keep state as is on transient network interruption
    } finally {
      set({ isLoading: false, isSessionRestoring: false });
    }
  },

  switchRole: async (role: RoleType) => {
    try {
      set({ isLoading: true, activeRole: role, error: null });
      if (get().user) {
        try {
          await api.auth.switchRole(role);
          await get().fetchSession();
        } catch {
          // Ignore if switch-role not permitted on current identity
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to switch role";
      set({ error: msg });
    } finally {
      set({ isLoading: false });
    }
  },

  setActiveRole: (role: RoleType) => {
    set({ activeRole: role });
  },

  login: async (email: string, password?: string) => {
    try {
      set({ isLoading: true, error: null });
      const res = await api.auth.login({ email, password });
      if (res.user) {
        if (typeof window !== "undefined" && res.token) {
          localStorage.setItem("mediapp_token", res.token);
        }
        set({ user: res.user, activeRole: res.user.role });
        try {
          await useCartStore.getState().fetchCart();
        } catch {
          // Ignore
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Login failed";
      set({ error: msg });
      throw err;
    } finally {
      set({ isLoading: false });
    }
  },

  logout: async () => {
    try {
      await api.auth.logout();
    } catch (err) {
      console.error(err);
    } finally {
      if (typeof window !== "undefined") {
        localStorage.removeItem("mediapp_token");
        sessionStorage.removeItem("mediapp_token");
        localStorage.removeItem("mediapp_active_portal");
        localStorage.removeItem("mediapp_cart_backup");
      }
      set({ user: null, activeRole: "customer" });
      try {
        await useCartStore.getState().clearCart();
      } catch {
        // Ignore
      }
    }
  },
}));
