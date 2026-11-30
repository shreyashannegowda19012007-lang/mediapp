import { create } from "zustand";
import { api, CartData, CartItem, Medicine } from "@/lib/api";

const GUEST_CART_KEY = "mediapp_guest_cart";
const CART_BACKUP_KEY = "mediapp_cart_backup";

interface CartState {
  cart: CartData | null;
  isOpen: boolean;
  isLoading: boolean;
  error: string | null;

  // Actions
  setIsOpen: (open: boolean) => void;
  fetchCart: () => Promise<void>;
  addItem: (medicineId: number, quantity?: number) => Promise<void>;
  updateQuantity: (cartItemId: number, quantity: number) => Promise<void>;
  removeItem: (cartItemId: number) => Promise<void>;
  clearCart: () => Promise<void>;
}

function calculatePricing(items: CartItem[]) {
  for (const item of items) {
    item.line_total = Math.round(item.unit_price * item.quantity * 100) / 100;
  }
  const subtotal = items.reduce((sum, item) => sum + (item.unit_price * item.quantity), 0);
  const delivery_fee = subtotal >= 299 || items.length === 0 ? 0 : 25;
  const tax = Math.round(subtotal * 0.05 * 100) / 100;
  const discount = 0;
  const total = Math.round((subtotal + delivery_fee + tax - discount) * 100) / 100;
  const has_prescription_items = items.some((item) => Boolean(item.prescription_required));
  return {
    pricing: { subtotal, delivery_fee, tax, discount, total },
    has_prescription_items,
  };
}

function getStoredGuestCart(): CartData {
  if (typeof window === "undefined") {
    return {
      cart_id: 0,
      pharmacy_id: 1,
      pharmacy_name: "Apollo Clinical Hub (Central)",
      items: [],
      pricing: { subtotal: 0, delivery_fee: 0, tax: 0, discount: 0, total: 0 },
      has_prescription_items: false,
    };
  }
  try {
    const raw = localStorage.getItem(GUEST_CART_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.items)) {
        const { pricing, has_prescription_items } = calculatePricing(parsed.items);
        return {
          cart_id: 0,
          pharmacy_id: parsed.pharmacy_id || 1,
          pharmacy_name: parsed.pharmacy_name || "Apollo Clinical Hub (Central)",
          items: parsed.items,
          pricing,
          has_prescription_items,
        };
      }
    }
  } catch (e) {
    console.warn("Failed to parse guest cart from localStorage:", e);
  }
  return {
    cart_id: 0,
    pharmacy_id: 1,
    pharmacy_name: "Apollo Clinical Hub (Central)",
    items: [],
    pricing: { subtotal: 0, delivery_fee: 0, tax: 0, discount: 0, total: 0 },
    has_prescription_items: false,
  };
}

function getInitialCart(): CartData {
  if (typeof window === "undefined") {
    return {
      cart_id: 0,
      pharmacy_id: 1,
      pharmacy_name: "Apollo Clinical Hub (Central)",
      items: [],
      pricing: { subtotal: 0, delivery_fee: 0, tax: 0, discount: 0, total: 0 },
      has_prescription_items: false,
    };
  }
  // Try backup cart first (authenticated or guest), then guest cart
  for (const key of [CART_BACKUP_KEY, GUEST_CART_KEY]) {
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.items) && parsed.items.length > 0) {
          const { pricing, has_prescription_items } = calculatePricing(parsed.items);
          return {
            cart_id: parsed.cart_id || 0,
            pharmacy_id: parsed.pharmacy_id || 1,
            pharmacy_name: parsed.pharmacy_name || "Apollo Clinical Hub (Central)",
            items: parsed.items,
            pricing: parsed.pricing || pricing,
            has_prescription_items: parsed.has_prescription_items ?? has_prescription_items,
            drug_interactions: parsed.drug_interactions,
          };
        }
      }
    } catch (e) {
      console.warn(`Failed to parse cart from ${key}:`, e);
    }
  }
  return {
    cart_id: 0,
    pharmacy_id: 1,
    pharmacy_name: "Apollo Clinical Hub (Central)",
    items: [],
    pricing: { subtotal: 0, delivery_fee: 0, tax: 0, discount: 0, total: 0 },
    has_prescription_items: false,
  };
}

function saveGuestCart(cart: CartData) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(GUEST_CART_KEY, JSON.stringify(cart));
  } catch (e) {
    console.warn("Failed to save guest cart to localStorage:", e);
  }
}

function saveCartBackup(cart: CartData) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(CART_BACKUP_KEY, JSON.stringify(cart));
  } catch (e) {
    console.warn("Failed to backup cart in localStorage:", e);
  }
}

function clearGuestCartStorage() {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(GUEST_CART_KEY);
  } catch (e) {
    console.warn("Failed to clear guest cart in localStorage:", e);
  }
}

export const useCartStore = create<CartState>((set, get) => ({
  cart: typeof window !== "undefined" ? getInitialCart() : null,
  isOpen: false,
  isLoading: false,
  error: null,

  setIsOpen: (open) => set({ isOpen: open }),

  fetchCart: async () => {
    try {
      set({ isLoading: true, error: null });

      // Check if there are unmerged guest cart items in localStorage to sync
      const guestCart = getStoredGuestCart();

      // 1. Try to fetch from server (works for authenticated session or Bearer token)
      let serverData: CartData | null = null;
      try {
        serverData = await api.cart.get();
      } catch {
        serverData = null;
      }

      if (serverData && serverData.items) {
        // Authenticated user: sync any local guest cart items into database cart
        if (guestCart.items.length > 0) {
          for (const gItem of guestCart.items) {
            try {
              await api.cart.addItem(gItem.medicine_id, gItem.quantity);
            } catch (e) {
              console.warn(`Could not sync guest cart item ${gItem.medicine_id}:`, e);
            }
          }
          clearGuestCartStorage();
          serverData = await api.cart.get();
        }

        saveCartBackup(serverData);
        set({ cart: serverData });
        return;
      }

      // 2. Unauthenticated / offline fallback: restore from persistent storage
      const fallbackCart = getInitialCart();
      set({ cart: fallbackCart });
    } catch {
      const fallbackCart = getInitialCart();
      set({ cart: fallbackCart });
    } finally {
      set({ isLoading: false });
    }
  },

  addItem: async (medicineId: number, quantity = 1) => {
    try {
      set({ isLoading: true, error: null });
      try {
        await api.cart.addItem(medicineId, quantity);
        const updated = await api.cart.get();
        clearGuestCartStorage();
        saveCartBackup(updated);
        set({ cart: updated, isOpen: true });
        return;
      } catch (serverErr) {
        // Check if error is unauthenticated; if not, throw for authenticated user
        const isAuthErr =
          serverErr instanceof Error &&
          (serverErr.message.includes("401") ||
            serverErr.message.toLowerCase().includes("authentication") ||
            serverErr.message.toLowerCase().includes("sign in"));
        const hasToken =
          typeof window !== "undefined" && Boolean(localStorage.getItem("mediapp_token"));
        if (!isAuthErr && hasToken) {
          throw serverErr;
        }
      }

      // Guest cart flow: retrieve genuine medicine catalog info
      let medInfo: Medicine | null = null;
      try {
        const medRes = await api.medicines.getById(medicineId);
        medInfo = medRes.medicine;
      } catch {
        const searchRes = await api.medicines.search({ limit: 100 });
        medInfo = searchRes.medicines?.find((m) => m.id === medicineId) || null;
      }

      const guestCart = getStoredGuestCart();
      const existing = guestCart.items.find((i) => i.medicine_id === medicineId);
      const unitPrice = medInfo ? medInfo.unit_price || medInfo.mrp || 45 : 45;
      const mrp = medInfo ? medInfo.mrp || unitPrice : unitPrice;

      if (existing) {
        existing.quantity += quantity;
        existing.unit_price = unitPrice;
        existing.mrp = mrp;
        existing.line_total = Math.round(unitPrice * existing.quantity * 100) / 100;
      } else {
        const newItem: CartItem = {
          cart_item_id: Date.now() + Math.floor(Math.random() * 1000),
          medicine_id: medicineId,
          quantity: quantity,
          name: medInfo ? medInfo.name : `Medicine #${medicineId}`,
          generic_name: medInfo ? medInfo.generic_name : "",
          strength: medInfo ? medInfo.strength : "",
          dosage_form: medInfo ? medInfo.dosage_form : "Tablet",
          category: medInfo ? medInfo.category : "General",
          prescription_required: medInfo ? medInfo.prescription_required : 0,
          mrp: mrp,
          unit_price: unitPrice,
          line_total: Math.round(unitPrice * quantity * 100) / 100,
          is_available: 1,
          stock_quantity: 99,
        };
        guestCart.items.push(newItem);
      }

      const { pricing, has_prescription_items } = calculatePricing(guestCart.items);
      guestCart.pricing = pricing;
      guestCart.has_prescription_items = has_prescription_items;

      saveGuestCart(guestCart);
      saveCartBackup(guestCart);
      set({ cart: guestCart, isOpen: true });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to add item to cart";
      set({ error: msg });
      throw err;
    } finally {
      set({ isLoading: false });
    }
  },

  updateQuantity: async (cartItemId: number, quantity: number) => {
    try {
      set({ isLoading: true, error: null });
      if (quantity <= 0) {
        await get().removeItem(cartItemId);
        return;
      }

      try {
        await api.cart.updateItem(cartItemId, quantity);
        const updated = await api.cart.get();
        saveCartBackup(updated);
        set({ cart: updated });
        return;
      } catch {
        // Fallback to guest update
      }

      const guestCart = getStoredGuestCart();
      const item = guestCart.items.find(
        (i) => i.cart_item_id === cartItemId || i.medicine_id === cartItemId
      );
      if (item) {
        item.quantity = quantity;
        const { pricing, has_prescription_items } = calculatePricing(guestCart.items);
        guestCart.pricing = pricing;
        guestCart.has_prescription_items = has_prescription_items;
        saveGuestCart(guestCart);
        saveCartBackup(guestCart);
        set({ cart: guestCart });
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to update item";
      set({ error: msg });
    } finally {
      set({ isLoading: false });
    }
  },

  removeItem: async (cartItemId: number) => {
    try {
      set({ isLoading: true, error: null });
      try {
        await api.cart.removeItem(cartItemId);
        const updated = await api.cart.get();
        saveCartBackup(updated);
        set({ cart: updated });
        return;
      } catch {
        // Fallback to guest removal
      }

      const guestCart = getStoredGuestCart();
      guestCart.items = guestCart.items.filter(
        (i) => i.cart_item_id !== cartItemId && i.medicine_id !== cartItemId
      );
      const { pricing, has_prescription_items } = calculatePricing(guestCart.items);
      guestCart.pricing = pricing;
      guestCart.has_prescription_items = has_prescription_items;
      saveGuestCart(guestCart);
      saveCartBackup(guestCart);
      set({ cart: guestCart });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to remove item";
      set({ error: msg });
    } finally {
      set({ isLoading: false });
    }
  },

  clearCart: async () => {
    try {
      set({ isLoading: true, error: null });
      try {
        await api.cart.clear();
      } catch {
        // ignore
      }
      clearGuestCartStorage();
      if (typeof window !== "undefined") {
        localStorage.removeItem(CART_BACKUP_KEY);
      }
      set({
        cart: {
          cart_id: 0,
          pharmacy_id: 1,
          pharmacy_name: "Apollo Clinical Hub (Central)",
          items: [],
          pricing: { subtotal: 0, delivery_fee: 0, tax: 0, discount: 0, total: 0 },
          has_prescription_items: false,
        },
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to clear cart";
      set({ error: msg });
    } finally {
      set({ isLoading: false });
    }
  },
}));
