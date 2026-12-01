import { create } from "zustand";
import { api, CartData, CartItem, Medicine } from "@/lib/api";

const GUEST_CART_KEY = "mediapp_guest_cart";
const CUSTOM_RX_KEY = "mediapp_custom_rx_cart";

interface CartState {
  cart: CartData | null;
  isOpen: boolean;
  isLoading: boolean;
  error: string | null;

  // Actions
  setIsOpen: (open: boolean) => void;
  fetchCart: () => Promise<void>;
  addItem: (medicineId: number, quantity?: number) => Promise<void>;
  addCustomRxItem: (item: { name: string; strength?: string; dosage_form?: string; unit_price?: number; quantity?: number }) => Promise<void>;
  updateQuantity: (cartItemId: number, quantity: number) => Promise<void>;
  removeItem: (cartItemId: number) => Promise<void>;
  clearCart: () => Promise<void>;
}

function getStoredCustomRxItems(): CartItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(CUSTOM_RX_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveCustomRxItems(items: CartItem[]) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(CUSTOM_RX_KEY, JSON.stringify(items));
  } catch {
    // ignore
  }
}

function clearCustomRxItems() {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(CUSTOM_RX_KEY);
  } catch {
    // ignore
  }
}

function mergeCustomRxIntoCart(baseCart: CartData): CartData {
  const customItems = getStoredCustomRxItems();
  if (customItems.length === 0) return baseCart;
  const merged = [...baseCart.items, ...customItems];
  const { pricing, has_prescription_items } = calculatePricing(merged);
  return {
    ...baseCart,
    items: merged,
    pricing,
    has_prescription_items: baseCart.has_prescription_items || has_prescription_items,
  };
}

function calculatePricing(items: CartItem[]) {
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

function saveGuestCart(cart: CartData) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(GUEST_CART_KEY, JSON.stringify(cart));
  } catch (e) {
    console.warn("Failed to save guest cart to localStorage:", e);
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
  cart: null,
  isOpen: false,
  isLoading: false,
  error: null,

  setIsOpen: (open) => set({ isOpen: open }),

  fetchCart: async () => {
    try {
      set({ isLoading: true, error: null });
      // 1. Try to fetch from server (works for authenticated session or Bearer token)
      const data = await api.cart.get();

      // Check if there are unmerged guest cart items in localStorage to sync
      const guestCart = getStoredGuestCart();
      if (guestCart.items.length > 0) {
        for (const gItem of guestCart.items) {
          try {
            await api.cart.addItem(gItem.medicine_id, gItem.quantity);
          } catch (e) {
            console.warn(`Could not sync guest cart item ${gItem.medicine_id}:`, e);
          }
        }
        clearGuestCartStorage();
        const mergedData = await api.cart.get();
        set({ cart: mergeCustomRxIntoCart(mergedData) });
        return;
      }

      set({ cart: mergeCustomRxIntoCart(data) });
    } catch {
      // 2. Unauthenticated guest fallback: Restore from persistent localStorage
      const guestCart = getStoredGuestCart();
      set({ cart: mergeCustomRxIntoCart(guestCart) });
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
        set({ cart: mergeCustomRxIntoCart(updated), isOpen: true });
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

      if (existing) {
        existing.quantity += quantity;
        existing.unit_price = unitPrice;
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
          unit_price: unitPrice,
          mrp: medInfo ? medInfo.mrp ?? unitPrice : unitPrice,
          line_total: unitPrice * quantity,
          is_available: 1,
          stock_quantity: 99,
        };
        guestCart.items.push(newItem);
      }

      const { pricing, has_prescription_items } = calculatePricing(guestCart.items);
      guestCart.pricing = pricing;
      guestCart.has_prescription_items = has_prescription_items;

      saveGuestCart(guestCart);
      set({ cart: mergeCustomRxIntoCart(guestCart), isOpen: true });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to add item to cart";
      set({ error: msg });
      throw err;
    } finally {
      set({ isLoading: false });
    }
  },

  addCustomRxItem: async (item) => {
    set({ isLoading: true, error: null });
    try {
      const existingCustom = getStoredCustomRxItems();
      const idx = existingCustom.findIndex(
        (c) => c.name.toLowerCase() === item.name.toLowerCase()
      );
      const qty = item.quantity ?? 1;
      const unitPrice = item.unit_price ?? 120;
      if (idx >= 0) {
        existingCustom[idx].quantity += qty;
      } else {
        existingCustom.push({
          cart_item_id: -(Date.now() + Math.floor(Math.random() * 1000)),
          medicine_id: 0,
          quantity: qty,
          name: item.name,
          generic_name: item.name,
          strength: item.strength || "Pending Verification",
          dosage_form: item.dosage_form || "Prescription Item",
          category: "Prescription (Pharmacist Review)",
          prescription_required: 1,
          mrp: unitPrice,
          unit_price: unitPrice,
          is_available: 1,
          stock_quantity: 1,
          requires_pharmacist_review: true,
        });
      }
      saveCustomRxItems(existingCustom);
      await get().fetchCart();
      set({ isOpen: true });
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

      if (cartItemId < 0) {
        const custom = getStoredCustomRxItems();
        const target = custom.find((i) => i.cart_item_id === cartItemId);
        if (target) {
          target.quantity = quantity;
          saveCustomRxItems(custom);
          await get().fetchCart();
        }
        return;
      }

      try {
        await api.cart.updateItem(cartItemId, quantity);
        const updated = await api.cart.get();
        set({ cart: mergeCustomRxIntoCart(updated) });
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
        set({ cart: mergeCustomRxIntoCart(guestCart) });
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
      if (cartItemId < 0) {
        const custom = getStoredCustomRxItems().filter((i) => i.cart_item_id !== cartItemId);
        saveCustomRxItems(custom);
        await get().fetchCart();
        return;
      }

      try {
        await api.cart.removeItem(cartItemId);
        const updated = await api.cart.get();
        set({ cart: mergeCustomRxIntoCart(updated) });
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
      set({ cart: mergeCustomRxIntoCart(guestCart) });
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
      clearCustomRxItems();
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
