/**
 * MediApp Clinical API Client
 * Strongly-typed asynchronous fetch interface communicating with the Flask REST API.
 */

export interface Medicine {
  id: number;
  name: string;
  generic_name: string;
  category: string;
  dosage_form: string;
  strength: string;
  manufacturer: string;
  prescription_required: number; // 0 or 1
  mrp: number;
  unit_price?: number;
  stock_quantity?: number;
  is_available?: number;
  uses?: string;
  side_effects?: string;
  contraindications?: string;
  cold_chain?: boolean; // Evaluated or mapped for temperature-sensitive items
  requires_cold_chain?: boolean | number; // Direct database column indicator
}

export interface GenericAlternativeItem {
  id: number;
  name: string;
  generic_name: string;
  active_ingredients?: string[];
  dosage_form: string;
  strength: string;
  route?: string;
  release_type?: string;
  price: number;
  mrp?: number;
  stock_quantity?: number;
  in_stock?: boolean;
  manufacturer: string;
  is_cheaper: boolean;
  savings_pct: number;
  savings_amount: number;
  match_category?: "A" | "B";
  match_type: string;
  is_bioequivalent?: boolean;
  verification_status?: string;
  requires_professional_review?: boolean;
}

export interface GenericAlternative {
  target_medicine?: {
    id: number;
    name: string;
    generic_name: string;
    strength?: string;
    dosage_form?: string;
    mrp: number;
    effective_price?: number;
  };
  has_alternatives?: boolean;
  has_verified_generic?: boolean;
  category_c_message?: string | null;
  alternatives?: GenericAlternativeItem[];
  therapeutic_alternatives?: GenericAlternativeItem[];
  // Legacy / fallback flat format
  brand_id?: number;
  brand_name?: string;
  generic_name?: string;
  brand_price?: number;
  savings_amount?: number;
  savings_percentage?: number;
  has_cheaper_generic?: boolean;
  generic_alternative?: {
    id: number;
    name: string;
    generic_name: string;
    dosage_form: string;
    strength: string;
    unit_price: number;
    manufacturer: string;
  } | null;
}

export interface CartItem {
  cart_item_id: number;
  medicine_id: number;
  quantity: number;
  name: string;
  generic_name: string;
  strength: string;
  dosage_form: string;
  category: string;
  prescription_required: number;
  mrp: number;
  unit_price: number;
  line_total?: number;
  is_available: number;
  stock_quantity: number;
  requires_pharmacist_review?: boolean;
}

export interface CartData {
  cart_id: number;
  pharmacy_id: number;
  pharmacy_name: string;
  items: CartItem[];
  pricing: {
    subtotal: number;
    delivery_fee: number;
    tax: number;
    discount: number;
    total: number;
  };
  has_prescription_items: boolean;
  drug_interactions?: {
    has_interactions: boolean;
    interactions: Array<{
      severity: string;
      description: string;
      drugs: string[];
    }>;
  };
}

export interface Order {
  id: number;
  order_number: string;
  status: string;
  order_status?: string;
  prescription_id?: number | null;
  payment_status: string;
  total_amount: number;
  delivery_address: string;
  created_at: string;
  estimated_delivery_time?: string;
  cold_chain?: boolean;
  delivery_agent_name?: string;
  delivery_agent_phone?: string;
  otp?: string;
  delivery_otp?: string;
  items?: Array<{
    id: number;
    medicine_name: string;
    quantity: number;
    unit_price: number;
    prescription_required: number;
  }>;
}

export interface StructuredPrescriptionItem {
  extracted_medicine_name: string;
  matched_medicine: {
    id: number;
    name: string;
    generic_name: string;
    strength: string;
    dosage_form: string;
    mrp: number;
    prescription_required: number;
  } | null;
  strength: string;
  dosage_form: string;
  dosage_instructions: string;
  frequency: string;
  duration: string;
  quantity: string;
  confidence: number;
  verification_status: "verified_match" | "uncertain_requires_verification";
  uncertain_fields: string[];
  salt_alternative?: {
    id: number;
    name: string;
    generic_name: string;
    dosage_form: string;
    strength: string;
    mrp: number;
    unit_price: number;
    stock_quantity: number;
  } | null;
}

export interface Prescription {
  id: number;
  user_id?: number;
  customer_id?: number;
  customer_name?: string;
  customer_email?: string;
  file_path?: string;
  original_filename: string;
  file_size?: number;
  mime_type?: string;
  status: "pending" | "verified" | "rejected";
  doctor_name?: string | null;
  patient_name?: string | null;
  prescription_date?: string | null;
  ocr_extracted_text?: string;
  extracted_text?: string;
  ocr_confidence?: number;
  ocr_provider?: string;
  detected_medicines?: string[];
  extracted_medicines?: string[];
  rejection_reason?: string | null;
  clinical_notes?: string | null;
  created_at: string;
}

export interface UserSession {
  user_id: number;
  email: string;
  full_name: string;
  role: "customer" | "pharmacy" | "delivery" | "admin";
  active_role?: "customer" | "pharmacy" | "delivery" | "admin";
  auth_provider?: "google" | "password" | "demo" | "legacy";
  phone?: string;
  authorized_roles?: string[];
  profile_image?: string;
}

async function apiFetch<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const defaultHeaders: HeadersInit = {
    Accept: "application/json",
  };

  if (!(options.body instanceof FormData)) {
    defaultHeaders["Content-Type"] = "application/json";
  }

  if (typeof window !== "undefined") {
    const token = localStorage.getItem("mediapp_token") || sessionStorage.getItem("mediapp_token");
    if (token) {
      (defaultHeaders as Record<string, string>)["Authorization"] = `Bearer ${token}`;
    }
  }

  const response = await fetch(endpoint, {
    ...options,
    headers: {
      ...defaultHeaders,
      ...options.headers,
    },
    credentials: "include",
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const errorMsg = data.error || data.message || `API Error: ${response.status} ${response.statusText}`;
    throw new Error(errorMsg);
  }

  return data as T;
}

export const api = {
  // Authentication & Session
  auth: {
    getSession: () => apiFetch<{ status: string; authenticated: boolean; user?: UserSession }>("/api/auth/session"),
    getCurrentUser: () =>
      apiFetch<{ status: string; authenticated: boolean; user?: UserSession & { address?: string } }>("/api/auth/me"),
    register: (payload: { email: string; password: string; full_name: string; phone: string; address?: string }) =>
      apiFetch<{ status: string; message: string; user: UserSession }>("/api/auth/register", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    login: async (credentials: { email: string; password?: string; role?: string }) => {
      const res = await apiFetch<{ status: string; user: UserSession; token?: string }>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify(credentials),
      });
      if (typeof window !== "undefined" && res.token) {
        localStorage.setItem("mediapp_token", res.token);
      }
      return res;
    },
    getPharmacies: () =>
      apiFetch<{ status: string; pharmacies: Array<{ id: number; name: string; address: string; city: string; pincode: string }> }>(
        "/api/auth/pharmacies"
      ),
    pharmacyLogin: async (pharmacy_id: number, password: string) => {
      const res = await apiFetch<{ status: string; user: UserSession; token?: string; pharmacy: { id: number; name: string } }>(
        "/api/auth/pharmacy-login",
        {
          method: "POST",
          body: JSON.stringify({ pharmacy_id, password }),
        }
      );
      if (typeof window !== "undefined" && res.token) {
        localStorage.setItem("mediapp_token", res.token);
      }
      return res;
    },
    getGoogleUrl: (origin?: string, role?: string) => {
      const params = new URLSearchParams();
      if (origin) params.append("origin", origin);
      if (role) params.append("role", role);
      const q = params.toString() ? `?${params.toString()}` : "";
      return apiFetch<{ status: string; url: string; state: string }>(`/api/auth/google/url${q}`);
    },
    switchRole: (role: "customer" | "pharmacy" | "delivery" | "admin") =>
      apiFetch<{ status: string; message: string; active_role: string; pharmacy_id?: number }>("/api/auth/switch-role", {
        method: "POST",
        body: JSON.stringify({ role }),
      }),
    logout: async () => {
      if (typeof window !== "undefined") {
        localStorage.removeItem("mediapp_token");
      }
      return apiFetch<{ status: string }>("/api/auth/logout", { method: "POST" });
    },
  },

  // Medicines & Discovery
  medicines: {
    search: (params: { q?: string; category?: string; dosage_form?: string; rx?: number; cold_chain?: number | boolean; page?: number; limit?: number }) => {
      const query = new URLSearchParams();
      if (params.q) query.append("q", params.q);
      if (params.category) query.append("category", params.category);
      if (params.dosage_form) query.append("dosage_form", params.dosage_form);
      if (params.rx !== undefined) query.append("rx", params.rx.toString());
      if (params.cold_chain !== undefined) query.append("cold_chain", params.cold_chain ? "1" : "0");
      if (params.page) query.append("page", params.page.toString());
      if (params.limit) query.append("limit", params.limit.toString());
      return apiFetch<{ status: string; medicines: Medicine[]; pagination: { total_count: number; total_pages: number; page: number } }>(
        `/api/medicines?${query.toString()}`
      );
    },
    getById: (id: number) => apiFetch<{ status: string; medicine: Medicine }>(`/api/medicines/${id}`),
    getCategories: () => apiFetch<{ status: string; categories: Array<{ category: string; count: number }> }>("/api/medicines/categories"),
    getDosageForms: () => apiFetch<{ status: string; dosage_forms: string[] }>("/api/medicines/dosage-forms"),
    getGenericAlternatives: (id: number) => apiFetch<GenericAlternative>(`/api/medicines/${id}/generic-alternatives`),
    checkDDI: (medicineIds: number[]) =>
      apiFetch<{ has_interactions: boolean; interactions: Array<{ severity: string; description: string; drugs: string[] }> }>(
        "/api/medicines/check-ddi",
        {
          method: "POST",
          body: JSON.stringify({ medicine_ids: medicineIds }),
        }
      ),
  },

  // Cart
  cart: {
    get: () => apiFetch<CartData>("/api/cart"),
    addItem: (medicine_id: number, quantity = 1) =>
      apiFetch<CartData>("/api/cart/items", {
        method: "POST",
        body: JSON.stringify({ medicine_id, quantity }),
      }),
    updateItem: (cart_item_id: number, quantity: number) =>
      apiFetch<CartData>(`/api/cart/items/${cart_item_id}`, {
        method: "PUT",
        body: JSON.stringify({ quantity }),
      }),
    removeItem: (cart_item_id: number) =>
      apiFetch<CartData>(`/api/cart/items/${cart_item_id}`, {
        method: "DELETE",
      }),
    clear: () => apiFetch<{ status: string }>("/api/cart", { method: "DELETE" }),
  },

  // Prescriptions & OCR
  prescriptions: {
    scan: (file: File) => {
      const formData = new FormData();
      formData.append("file", file);
      return apiFetch<{ status: string; ocr_status: string; extracted_text?: string; detected_medicines?: string[]; ocr_confidence?: number }>(
        "/api/prescriptions/scan",
        {
          method: "POST",
          body: formData,
        }
      );
    },
    upload: (file: File) => {
      const formData = new FormData();
      formData.append("file", file);
      return apiFetch<{
        status: string;
        prescription_id: number;
        ocr_status: string;
        detected_medicines?: string[];
        structured_items?: StructuredPrescriptionItem[];
        raw_text?: string;
        ocr_confidence?: number;
        ocr_provider?: string;
      }>(
        "/api/prescriptions/upload",
        {
          method: "POST",
          body: formData,
        }
      );
    },
    list: (status?: string) =>
      apiFetch<{ status: string; prescriptions: Prescription[] }>(
        `/api/prescriptions${status ? `?status=${status}` : ""}`
      ),
    verify: (id: number, approvedMedicines?: string[], notes?: string) =>
      apiFetch<{ status: string; message: string }>(`/api/prescriptions/${id}/verify`, {
        method: "POST",
        body: JSON.stringify({ decision: "verified", approved_medicines: approvedMedicines, clinical_notes: notes }),
      }),
    reject: (id: number, reason: string) =>
      apiFetch<{ status: string; message: string }>(`/api/prescriptions/${id}/reject`, {
        method: "POST",
        body: JSON.stringify({ decision: "rejected", reason, rejection_reason: reason }),
      }),
  },

  // Orders & Lifecycle
  orders: {
    list: () => apiFetch<{ status: string; orders: Order[] }>("/api/orders"),
    getById: (id: number | string) => apiFetch<{ status: string; order: Record<string, unknown> }>(`/api/orders/${id}`),
    create: (payload: { delivery_address: string; prescription_id?: number; payment_method?: string }) =>
      apiFetch<{ status: string; order_id: number; order_number: string; total_amount: number; order?: Order }>("/api/orders", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    cancel: (id: number | string, reason?: string) =>
      apiFetch<{ status: string; message: string; order?: Order }>(`/api/orders/${id}/cancel`, {
        method: "POST",
        body: JSON.stringify({ reason: reason || "Cancelled by customer" }),
      }),
  },

  // Pharmacy Clinical Desk
  pharmacy: {
    getPendingOrders: () => apiFetch<{ status: string; orders: Order[] }>("/api/pharmacy/orders"),
    getOrders: () => apiFetch<{ status: string; orders: Order[] }>("/api/pharmacy/orders"),
    acceptOrder: (orderId: number | string) =>
      apiFetch<{ status: string; message?: string }>(`/api/pharmacy/orders/${orderId}/accept`, { method: "POST" }),
    packOrder: (orderId: number | string) =>
      apiFetch<{ status: string }>(`/api/pharmacy/orders/${orderId}/pack`, { method: "POST" }),
    dispatchOrder: (orderId: number | string, coldChainBatch?: string) =>
      apiFetch<{ status: string }>(`/api/pharmacy/orders/${orderId}/dispatch`, {
        method: "POST",
        body: JSON.stringify({ cold_chain_batch: coldChainBatch || "CC-2026-N8" }),
      }),
    confirmPickup: (orderId: number | string) =>
      apiFetch<{ status: string; message: string }>(`/api/pharmacy/orders/${orderId}/confirm-pickup`, { method: "POST" }),
    rejectOrder: (orderId: number | string, reason?: string) =>
      apiFetch<{ status: string; message?: string }>(`/api/pharmacy/orders/${orderId}/reject`, {
        method: "POST",
        body: JSON.stringify({ reason: reason || "Rejected by pharmacy" }),
      }),
    getInventory: () =>
      apiFetch<{
        status: string;
        inventory: Array<{
          medicine_id: number;
          name: string;
          generic_name?: string;
          category?: string;
          stock_quantity: number;
          unit_price: number;
          is_available?: number;
        }>;
      }>("/api/pharmacy/inventory"),
    updateInventory: (medicineId: number, payload: { stock_quantity?: number; is_available?: boolean; unit_price?: number }) =>
      apiFetch<{ status: string }>(`/api/pharmacy/inventory/${medicineId}`, {
        method: "PUT",
        body: JSON.stringify(payload),
      }),
    getDashboard: () =>
      apiFetch<{
        status: string;
        pharmacy: Record<string, unknown>;
        metrics: Record<string, number>;
        financials: {
          demo_mode: boolean;
          label: string;
          total_orders: number;
          completed_orders: number;
          current_orders: number;
          gross_sales: number;
          platform_commission: number;
          net_earnings: number;
          pending_payout: number;
          approved_payout: number;
          paid_payout: number;
          payout_history: Array<{ id: number; payout_reference: string; amount: number; status: string; notes: string; created_at: string; paid_at?: string }>;
        };
      }>("/api/pharmacy/dashboard"),
    getEarnings: () =>
      apiFetch<{ status: string; pharmacy_id: number; financials: Record<string, unknown> }>("/api/pharmacy/earnings"),
  },

  // Delivery Logistics
  delivery: {
    getDashboard: () =>
      apiFetch<{
        status: string;
        available_orders: Array<Record<string, unknown>>;
        active_orders: Array<Record<string, unknown>>;
        completed_deliveries: Array<Record<string, unknown>>;
        rejected_orders: Array<Record<string, unknown>>;
        earnings: {
          payout_rate: number;
          today: number;
          week: number;
          month: number;
          total_earnings: number;
          total_deliveries: number;
          pending_payout: number;
          paid_payout: number;
          history: Array<Record<string, unknown>>;
        };
      }>("/api/delivery/dashboard"),
    getAvailableRuns: async () => {
      const res = await apiFetch<Record<string, unknown>>("/api/delivery/available");
      const list = ((res.orders || res.available_orders || []) as unknown) as Order[];
      return { status: (res.status as string) || "success", orders: list };
    },
    acceptRun: (orderId: number | string) =>
      apiFetch<{ status: string; message?: string; order?: Record<string, unknown> }>(`/api/delivery/orders/${orderId}/accept`, { method: "POST" }),
    rejectRun: (orderId: number | string, reason?: string) =>
      apiFetch<{ status: string; message: string }>(`/api/delivery/orders/${orderId}/reject`, {
        method: "POST",
        body: JSON.stringify({ reason: reason || "Declined by delivery partner" }),
      }),
    pickup: (orderId: number | string) =>
      apiFetch<{ status: string; message: string }>(`/api/delivery/orders/${orderId}/pickup`, { method: "POST" }),
    markInTransit: (orderId: number | string) =>
      apiFetch<{ status: string; message: string }>(`/api/delivery/orders/${orderId}/in-transit`, { method: "POST" }),
    completeDelivery: (orderId: number | string, proof?: string) =>
      apiFetch<{ status: string; message: string; payout_amount: number }>(`/api/delivery/orders/${orderId}/complete`, {
        method: "POST",
        body: JSON.stringify({ proof: proof || "Delivered to customer" }),
      }),
    updateLocation: (latitude: number, longitude: number) =>
      apiFetch<{ status: string; location: { latitude: number; longitude: number } }>("/api/delivery/location", {
        method: "POST",
        body: JSON.stringify({ latitude, longitude }),
      }),
    verifyHandoff: (orderId: number | string, otp: string) =>
      apiFetch<{ status: string; message: string }>(`/api/delivery/orders/${orderId}/verify-otp`, {
        method: "POST",
        body: JSON.stringify({ otp }),
      }),
    getEarnings: () =>
      apiFetch<{
        status: string;
        delivery_person_id: number;
        financials: {
          demo_mode: boolean;
          label: string;
          accepted_deliveries: number;
          completed_deliveries: number;
          rejected_deliveries: number;
          total_earnings: number;
          earnings_today: number;
          earnings_week: number;
          earnings_month: number;
          pending_payout: number;
          approved_payout: number;
          paid_payout: number;
          payout_history: Array<{ id: number; payout_reference: string; amount: number; status: string; notes: string; created_at: string; paid_at?: string }>;
        };
      }>("/api/delivery/earnings"),
  },

  // Payment Processing & Gateways (MediApp Pay)
  payments: {
    createOrder: (orderId: number | string, paymentMethod = "UPI") =>
      apiFetch<{ status: string; payment_order: Record<string, unknown> }>("/api/payments/create-order", {
        method: "POST",
        body: JSON.stringify({ order_id: orderId, payment_method: paymentMethod }),
      }),
    verify: (orderId: number | string, paymentData: Record<string, unknown>) =>
      apiFetch<{
        status: string;
        message?: string;
        order_id?: string;
        amount?: number;
        transaction_reference?: string;
        payment_method?: string;
        disclosure?: string;
      }>("/api/payments/verify", {
        method: "POST",
        body: JSON.stringify({ order_id: orderId, ...paymentData }),
      }),
    myTransactions: () =>
      apiFetch<{
        status: string;
        transactions: Array<{
          id: number;
          order_id: string;
          amount: number;
          currency: string;
          payment_method: string;
          status: string;
          display_status: string;
          transaction_reference: string;
          order_status: string;
          order_payment_status: string;
          failure_reason?: string;
          disclosure: string;
          created_at: string;
        }>;
      }>("/api/payments/my-transactions"),
  },

  // AI Clinical Consultation & Emergency Triage
  ai: {
    consult: (
      query: string,
      options?: {
        history?: Array<{ role: "user" | "model"; text: string }>;
        conversation_id?: string | null;
        new_conversation?: boolean;
      }
    ) =>
      apiFetch<{ status: string; result: Record<string, unknown> }>("/api/ai/consult", {
        method: "POST",
        body: JSON.stringify({
          query,
          history: options?.history,
          conversation_id: options?.conversation_id || undefined,
          new_conversation: options?.new_conversation || false,
        }),
      }),
  },

  // Admin Oversight & Analytics
  admin: {
    getAnalytics: (timeframe?: string) =>
      apiFetch<{
        status: string;
        metrics: {
          total_revenue: number;
          total_orders: number;
          cold_chain_compliance_rate: number;
          avg_fulfillment_time_mins: number;
          generic_savings_total: number;
          low_stock_alerts?: number;
          hourly_fulfillment?: Array<{ hour: string; orders: number; avgMins: number }>;
          category_savings?: Array<{ category: string; savingsPct: number; brandedPrice: number; genericPrice: number }>;
          [key: string]: unknown;
        };
        pharmacy_performance: Array<{ id: number; name: string; status: string; orders_count: number; sales_amount: number }>;
        recent_orders: Array<Record<string, unknown>>;
        recent_activity: Array<{ id: number; action: string; timestamp: string; details: string }>;
        low_stock?: Array<{ id: number; name: string; generic_name: string; stock: number; minThreshold: number; pharmacy: string; status: string }>;
        hourly_fulfillment?: Array<{ hour: string; orders: number; avgMins: number }>;
        category_savings?: Array<{ category: string; savingsPct: number; brandedPrice: number; genericPrice: number }>;
      }>(timeframe && timeframe !== "all" ? `/api/admin/analytics?timeframe=${encodeURIComponent(timeframe)}` : "/api/admin/analytics"),
    getPharmacies: () =>
      apiFetch<{ status: string; pharmacies: Array<Record<string, unknown>> }>("/api/admin/pharmacies"),
    createPharmacy: (payload: {
      name: string;
      address: string;
      city?: string;
      pincode?: string;
      phone: string;
      email: string;
      license_number?: string;
      password: string;
    }) =>
      apiFetch<{ status: string; message: string; pharmacy: Record<string, unknown> }>("/api/admin/pharmacies", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    updatePharmacyStatus: (pharmacyId: number, status: "approved" | "suspended" | "pending" | "rejected") =>
      apiFetch<{ status: string; message: string }>(`/api/admin/pharmacies/${pharmacyId}/status`, {
        method: "PUT",
        body: JSON.stringify({ status }),
      }),
    resetPharmacyPassword: (pharmacyId: number, password: string) =>
      apiFetch<{ status: string; message: string }>(`/api/admin/pharmacies/${pharmacyId}/reset-password`, {
        method: "POST",
        body: JSON.stringify({ password }),
      }),
    getDeliveryPartners: () =>
      apiFetch<{ status: string; delivery_partners: Array<Record<string, unknown>> }>("/api/admin/delivery-partners"),
    createDeliveryPartner: (payload: {
      full_name: string;
      email: string;
      phone: string;
      vehicle_type: string;
      vehicle_number: string;
      driving_license: string;
      password: string;
      status?: "approved" | "pending";
    }) =>
      apiFetch<{ status: string; message: string; user_id: number; delivery_status: string }>(
        "/api/admin/delivery-partners",
        {
          method: "POST",
          body: JSON.stringify(payload),
        }
      ),
    updateDeliveryPartnerStatus: (userId: number, status: "approved" | "suspended" | "pending") =>
      apiFetch<{ status: string; message: string }>(`/api/admin/delivery-partners/${userId}/status`, {
        method: "PUT",
        body: JSON.stringify({ status }),
      }),
    resetDeliveryPartnerPassword: (userId: number, password: string) =>
      apiFetch<{ status: string; message: string }>(`/api/admin/delivery-partners/${userId}/reset-password`, {
        method: "POST",
        body: JSON.stringify({ password }),
      }),
    updatePayoutRate: (delivery_payout_rate: number) =>
      apiFetch<{ status: string; delivery_payout_rate: number }>("/api/admin/settings/payout-rate", {
        method: "PUT",
        body: JSON.stringify({ delivery_payout_rate }),
      }),
    getOrders: (status?: string) =>
      apiFetch<{ status: string; orders: Array<Record<string, unknown>> }>(
        status ? `/api/admin/orders?status=${encodeURIComponent(status)}` : "/api/admin/orders"
      ),
    interveneOrder: (orderId: string, target_status: string, reason: string) =>
      apiFetch<{ status: string; message: string; order: Record<string, unknown> }>(`/api/admin/orders/${orderId}/intervene`, {
        method: "POST",
        body: JSON.stringify({ target_status, reason }),
      }),
    getAuditLogs: () =>
      apiFetch<{ status: string; audit_logs: Array<Record<string, unknown>>; logs: Array<Record<string, unknown>> }>("/api/admin/audit-logs"),
    getFinancials: () =>
      apiFetch<{
        status: string;
        demo_mode: boolean;
        label: string;
        settings: { commission_rate_pct: number; delivery_payout_per_order: number };
        summary: {
          total_payment_attempts?: number;
          customer_payments_received: number;
          successful_payments_count: number;
          failed_payments_count: number;
          cancelled_payments_count?: number;
          refunds_amount: number;
          refunds_count: number;
          gross_medicine_sales: number;
          platform_commission_revenue: number;
          pharmacy_net_earnings: number;
          delivery_partner_earnings: number;
          pending_payouts: number;
          completed_payouts: number;
        };
        payment_method_breakdown?: Array<{ method: string; count: number; success_amount: number }>;
        transactions?: Array<{
          id: number;
          order_id: string;
          customer_name: string;
          customer_email: string;
          order_status: string;
          payment_method: string;
          amount: number;
          status: string;
          transaction_reference: string;
          created_at: string;
        }>;
        pharmacy_analytics: Array<{
          recipient_type: string;
          recipient_id: number;
          name: string;
          city: string;
          total_orders: number;
          gross_sales: number;
          net_earnings: number;
          pending_payout: number;
          paid_payout: number;
        }>;
        delivery_analytics: Array<{
          recipient_type: string;
          recipient_id: number;
          name: string;
          email: string;
          completed_deliveries: number;
          total_earnings: number;
          pending_payout: number;
          paid_payout: number;
        }>;
        ledger_entries: Array<{
          id: number;
          entry_type: string;
          order_id?: string;
          payout_id?: number;
          entity_type: string;
          entity_id: number;
          amount: number;
          description: string;
          created_at: string;
        }>;
      }>("/api/admin/financials"),
    simulatePayout: (payload: { recipient_type: "pharmacy" | "delivery"; recipient_id: number; action: "approve" | "pay" | "fail"; notes?: string }) =>
      apiFetch<{ status: string; payout: Record<string, unknown> }>("/api/admin/payouts/simulate", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    updateFinancialSettings: (payload: { commission_rate_pct?: number; delivery_payout_per_order?: number }) =>
      apiFetch<{ status: string; settings: { commission_rate_pct: number; delivery_payout_per_order: number } }>("/api/admin/settings/financial", {
        method: "PUT",
        body: JSON.stringify(payload),
      }),
  },
};
