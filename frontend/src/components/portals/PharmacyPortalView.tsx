"use client";

import React, { useState, useEffect, useCallback } from "react";
import {
  Store,
  RefreshCw,
  Search,
  Check,
  CheckCircle2,
  XCircle,
  Package,
  Truck,
  ArrowLeft,
  Plus,
  Minus,
  Lock,
  Bell,
  AlertTriangle,
  FileText
} from "lucide-react";
import { api } from "@/lib/api";
import { useAuthStore } from "@/store/useAuthStore";
import { useRealtimeSync, RealtimeEvent } from "@/lib/useRealtimeSync";
import { PharmacistReviewDesk } from "@/components/clinical/PharmacistReviewDesk";

interface PharmacyPortalViewProps {
  onBackToPortals: () => void;
}

type OrderTab = "new" | "current" | "ready" | "completed" | "rejected";

interface PharmacyOption {
  id: number;
  name: string;
  address: string;
  city: string;
  pincode: string;
}

interface PharmacyOrderItem {
  medicine_id: number;
  medicine_name: string;
  strength?: string;
  quantity: number;
  unit_price: number;
  total_price: number;
}

interface PharmacyOrderRecord {
  id: string;
  order_status: string;
  total_amount: number;
  customer_name?: string;
  customer_phone?: string;
  delivery_address?: string;
  prescription_id?: number | null;
  delivery_person_name?: string | null;
  created_at?: string;
  cancellation_reason?: string | null;
  items?: PharmacyOrderItem[];
  items_count?: number;
}

interface InventoryItem {
  medicine_id: number;
  name: string;
  generic_name?: string;
  category?: string;
  unit_price: number;
  stock_quantity: number;
  is_available?: number;
}

export function PharmacyPortalView({ onBackToPortals }: PharmacyPortalViewProps) {
  const { user, isSessionRestoring, logout, fetchSession } = useAuthStore();
  const isAuthorizedPharmacy =
    !!user &&
    (user.role === "pharmacy" ||
      user.active_role === "pharmacy" ||
      user.role === "admin" ||
      (user.authorized_roles || []).includes("pharmacy"));

  // Pharmacy Login state (shop selector + password)
  const [pharmacyOptions, setPharmacyOptions] = useState<PharmacyOption[]>([]);
  const [selectedPharmacyId, setSelectedPharmacyId] = useState<number>(1);
  const [loginPassword, setLoginPassword] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  // Dashboard state
  const [section, setSection] = useState<"orders" | "prescriptions" | "inventory">("orders");
  const [orderTab, setOrderTab] = useState<OrderTab>("new");
  const [orders, setOrders] = useState<PharmacyOrderRecord[]>([]);
  const [inventory, setInventory] = useState<InventoryItem[]>([]);
  const [searchFilter, setSearchFilter] = useState("");
  const [isLoadingOrders, setIsLoadingOrders] = useState(false);
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [liveNotice, setLiveNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [financials, setFinancials] = useState<{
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
  }>({
    total_orders: 0,
    completed_orders: 0,
    current_orders: 0,
    gross_sales: 0,
    platform_commission: 0,
    net_earnings: 0,
    pending_payout: 0,
    approved_payout: 0,
    paid_payout: 0,
    payout_history: [],
  });

  useEffect(() => {
    if (!isAuthorizedPharmacy) {
      api.auth
        .getPharmacies()
        .then((res) => {
          const list = res.pharmacies || [];
          setPharmacyOptions(list);
          if (list.length > 0) setSelectedPharmacyId(list[0].id);
        })
        .catch(() => {});
    }
  }, [isAuthorizedPharmacy]);

  const fetchPharmacyData = useCallback(
    async (showSpinner = false) => {
      if (!isAuthorizedPharmacy) return;
      if (showSpinner) setIsLoadingOrders(true);
      try {
        const [ordRes, invRes, dashRes] = await Promise.all([
          api.pharmacy.getOrders(),
          api.pharmacy.getInventory(),
          api.pharmacy.getDashboard().catch(() => null),
        ]);
        setOrders((ordRes.orders || []) as unknown as PharmacyOrderRecord[]);
        setInventory(invRes.inventory || []);
        if (dashRes && dashRes.financials) {
          setFinancials(dashRes.financials);
        }
        setErrorMsg(null);
      } catch (e) {
        setErrorMsg(e instanceof Error ? e.message : "Failed to load pharmacy orders.");
      } finally {
        setIsLoadingOrders(false);
      }
    },
    [isAuthorizedPharmacy]
  );

  useEffect(() => {
    if (isAuthorizedPharmacy) {
      void fetchPharmacyData(false);
    }
  }, [isAuthorizedPharmacy, fetchPharmacyData]);

  const handleRealtimeEvent = useCallback((ev: RealtimeEvent) => {
    const oid = ev.order_id ? `#${ev.order_id}` : "";
    if (ev.event_type === "order.created") setLiveNotice(`New incoming order ${oid}`);
    else if (ev.event_type === "order.assigned") setLiveNotice(`Delivery partner assigned to ${oid}`);
    else if (ev.event_type === "order.picked_up") setLiveNotice(`Pickup confirmed for ${oid}`);
    else if (ev.event_type === "order.delivered") setLiveNotice(`Order ${oid} delivered to customer`);
    else if (ev.event_type === "order.cancelled") setLiveNotice(`Order ${oid} was cancelled`);
  }, []);

  const { connectionState } = useRealtimeSync({
    enabled: isAuthorizedPharmacy,
    onEvent: handleRealtimeEvent,
    onSync: () => {
      void fetchPharmacyData(false);
    },
  });

  const handlePharmacyLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setIsLoggingIn(true);
    try {
      await api.auth.pharmacyLogin(selectedPharmacyId, loginPassword);
      await fetchSession();
      setLoginPassword("");
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : "Invalid pharmacy credentials.");
    } finally {
      setIsLoggingIn(false);
    }
  };

  const runOrderAction = async (orderId: string, fn: () => Promise<unknown>, successText: string) => {
    setBusyOrderId(orderId);
    setErrorMsg(null);
    try {
      await fn();
      setLiveNotice(successText);
      await fetchPharmacyData(false);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "Order action failed.");
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleStockChange = async (medicineId: number, currentStock: number, delta: number) => {
    const nextStock = Math.max(0, currentStock + delta);
    try {
      await api.pharmacy.updateInventory(medicineId, { stock_quantity: nextStock });
      setInventory((prev) =>
        prev.map((it) => (it.medicine_id === medicineId ? { ...it, stock_quantity: nextStock } : it))
      );
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "Failed to update inventory.");
    }
  };

  const handleToggleStock = async (medicineId: number, currentAvail: number | undefined) => {
    const nextAvail = !currentAvail;
    try {
      await api.pharmacy.updateInventory(medicineId, { is_available: nextAvail });
      setInventory((prev) =>
        prev.map((it) => (it.medicine_id === medicineId ? { ...it, is_available: nextAvail ? 1 : 0 } : it))
      );
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "Failed to update availability.");
    }
  };

  // Bucket orders into the 5 required dashboard tabs
  const newOrders = orders.filter((o) => ["PLACED", "AWAITING_PRESCRIPTION", "PRESCRIPTION_VERIFIED"].includes(o.order_status));
  const currentOrders = orders.filter((o) => ["ACCEPTED", "PREPARING", "DELIVERY_ASSIGNED"].includes(o.order_status));
  const readyOrders = orders.filter((o) => o.order_status === "READY_FOR_PICKUP");
  const completedOrders = orders.filter((o) => ["PICKED_UP", "IN_TRANSIT", "DELIVERED"].includes(o.order_status));
  const rejectedOrders = orders.filter((o) => ["CANCELLED", "DELIVERY_FAILED"].includes(o.order_status));

  const tabOrdersMap: Record<OrderTab, PharmacyOrderRecord[]> = {
    new: newOrders,
    current: currentOrders,
    ready: readyOrders,
    completed: completedOrders,
    rejected: rejectedOrders,
  };
  const visibleOrders = tabOrdersMap[orderTab];

  const filteredInventory = inventory.filter(
    (item) =>
      item.name.toLowerCase().includes(searchFilter.toLowerCase()) ||
      (item.generic_name || "").toLowerCase().includes(searchFilter.toLowerCase()) ||
      (item.category || "").toLowerCase().includes(searchFilter.toLowerCase())
  );

  if (isSessionRestoring) {
    return (
      <div className="min-h-screen bg-[#070b14] text-slate-100 flex items-center justify-center">
        <div className="flex items-center gap-3 text-slate-400 text-sm">
          <div className="w-5 h-5 border-2 border-purple-400 border-t-transparent rounded-full animate-spin" />
          <span>Verifying pharmacy session...</span>
        </div>
      </div>
    );
  }

  if (!isAuthorizedPharmacy) {
    return (
      <div className="min-h-screen bg-[#070b14] text-slate-100 flex flex-col">
        <header className="border-b border-slate-800/80 px-6 py-3.5 flex items-center justify-between">
          <button
            onClick={onBackToPortals}
            className="text-slate-400 hover:text-white flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1.5 rounded-lg border border-slate-800 bg-slate-900/60 cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            All portals
          </button>
          <div className="flex items-center gap-2 font-bold text-white text-sm">
            <Store className="h-4 w-4 text-purple-400" />
            <span>MediApp Pharmacy Partner</span>
          </div>
          <div className="w-20" />
        </header>

        <main className="flex-1 flex items-center justify-center p-6">
          <form onSubmit={handlePharmacyLogin} className="max-w-md w-full bg-[#0c1220] border border-slate-800 rounded-2xl p-7 space-y-4 shadow-2xl">
            <div className="w-12 h-12 rounded-2xl bg-purple-500/10 border border-purple-500/20 flex items-center justify-center mx-auto text-purple-400">
              <Lock className="h-6 w-6" />
            </div>
            <div className="text-center">
              <h1 className="text-xl font-bold text-white">Pharmacy Partner Login</h1>
              <p className="text-xs text-slate-400 mt-1">
                Select your registered pharmacy and enter the store password assigned by the Administrator.
              </p>
            </div>

            {user && !isAuthorizedPharmacy && (
              <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs">
                Currently signed in as {user.email} ({user.role}). Sign in below with your Pharmacy credentials to switch.
              </div>
            )}

            {loginError && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs">
                {loginError}
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1">Registered Pharmacy</label>
              <select
                id="select-pharmacy-login"
                value={selectedPharmacyId}
                onChange={(e) => setSelectedPharmacyId(Number(e.target.value))}
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white focus:outline-none focus:border-purple-500"
              >
                {pharmacyOptions.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} — {p.city}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1">Pharmacy Password</label>
              <input
                id="input-pharmacy-password"
                type="password"
                required
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                placeholder="Enter assigned pharmacy password"
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white focus:outline-none focus:border-purple-500"
              />
            </div>

            <button
              id="btn-pharmacy-login"
              type="submit"
              disabled={isLoggingIn}
              className="w-full py-2.5 px-4 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-semibold text-sm cursor-pointer disabled:opacity-50"
            >
              {isLoggingIn ? "Signing In..." : "Sign In to Pharmacy Desk"}
            </button>
          </form>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#070b14] text-slate-100 flex flex-col font-sans">
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#070b14]/95 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <button
              onClick={onBackToPortals}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800 hover:border-slate-700 text-xs font-semibold text-slate-300 hover:text-white cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              All portals
            </button>
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-purple-500/15 border border-purple-500/30 flex items-center justify-center text-purple-400">
                <Store className="h-4 w-4" />
              </div>
              <div>
                <h1 className="text-sm font-bold text-white leading-tight">Pharmacy Partner Desk</h1>
                <p className="text-[11px] text-slate-400">
                  {user.full_name} • Live Sync:{" "}
                  <span className={connectionState === "connected" ? "text-emerald-400" : "text-amber-400"}>
                    {connectionState}
                  </span>
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              onClick={() => setSection("orders")}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                section === "orders" ? "bg-purple-600 text-white" : "bg-slate-900 border border-slate-800 text-slate-300"
              }`}
            >
              Orders ({orders.length})
            </button>
            <button
              id="btn-pharmacy-prescriptions"
              onClick={() => setSection("prescriptions")}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                section === "prescriptions" ? "bg-purple-600 text-white" : "bg-slate-900 border border-slate-800 text-slate-300"
              }`}
            >
              Rx Review Desk
            </button>
            <button
              onClick={() => setSection("inventory")}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                section === "inventory" ? "bg-purple-600 text-white" : "bg-slate-900 border border-slate-800 text-slate-300"
              }`}
            >
              Inventory ({inventory.length})
            </button>
            <button
              onClick={() => void fetchPharmacyData(true)}
              disabled={isLoadingOrders}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800 hover:border-slate-700 text-xs font-semibold text-slate-300 hover:text-white cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isLoadingOrders ? "animate-spin" : ""}`} />
              Refresh
            </button>
            <button
              onClick={() => logout()}
              className="px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800 hover:border-rose-500/40 text-xs font-semibold text-slate-300 hover:text-rose-300 cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {liveNotice && (
          <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs font-medium flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Bell className="h-4 w-4 shrink-0" />
              <span>{liveNotice}</span>
            </div>
            <button onClick={() => setLiveNotice(null)} className="text-emerald-400 hover:text-white text-xs cursor-pointer">
              Dismiss
            </button>
          </div>
        )}

        {errorMsg && (
          <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs font-medium flex items-center justify-between">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
            <button onClick={() => setErrorMsg(null)} className="text-rose-400 hover:text-white text-xs cursor-pointer">
              Dismiss
            </button>
          </div>
        )}

        {section === "orders" && (
          <>
            {/* 5 Dashboard Order Tabs */}
            <div className="flex flex-wrap gap-2 border-b border-slate-800 pb-3">
              {(
                [
                  { id: "new", label: `New Orders (${newOrders.length})` },
                  { id: "current", label: `Current Orders (${currentOrders.length})` },
                  { id: "ready", label: `Ready for Pickup (${readyOrders.length})` },
                  { id: "completed", label: `Completed Orders (${completedOrders.length})` },
                  { id: "rejected", label: `Rejected / Cancelled (${rejectedOrders.length})` },
                ] as Array<{ id: OrderTab; label: string }>
              ).map((t) => (
                <button
                  key={t.id}
                  onClick={() => setOrderTab(t.id)}
                  className={`px-4 py-2 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                    orderTab === t.id
                      ? "bg-purple-600 text-white"
                      : "bg-[#0c1220] border border-slate-800 text-slate-400 hover:text-white"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {visibleOrders.length === 0 ? (
              <div className="bg-[#0c1220] border border-slate-800 rounded-2xl p-10 text-center text-slate-400 text-sm">
                No orders in this queue. Incoming orders appear automatically in real time.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {visibleOrders.map((ord) => (
                  <div key={ord.id} className="bg-[#0c1220] border border-slate-800 rounded-2xl p-5 space-y-4">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <span className="text-xs font-mono font-bold text-purple-400">{ord.id}</span>
                        <h3 className="text-sm font-bold text-white mt-0.5">
                          {ord.customer_name || "Customer"}{" "}
                          {ord.customer_phone ? <span className="text-slate-400 font-normal">({ord.customer_phone})</span> : null}
                        </h3>
                        <p className="text-xs text-slate-400 mt-0.5">{ord.delivery_address}</p>
                      </div>
                      <span className="px-2.5 py-1 rounded-lg bg-purple-500/15 border border-purple-500/30 text-purple-300 text-xs font-bold">
                        {ord.order_status}
                      </span>
                    </div>

                    {ord.items && ord.items.length > 0 && (
                      <div className="text-xs bg-slate-900/60 border border-slate-800 rounded-xl p-3 space-y-1">
                        {ord.items.map((it, idx) => (
                          <div key={idx} className="flex justify-between text-slate-300">
                            <span>
                              {it.medicine_name} {it.strength || ""} x{it.quantity}
                            </span>
                            <span className="font-mono">₹{Number(it.total_price || 0).toFixed(2)}</span>
                          </div>
                        ))}
                        <div className="flex justify-between font-bold text-white pt-1.5 border-t border-slate-800">
                          <span>Total Order Value</span>
                          <span>₹{Number(ord.total_amount || 0).toFixed(2)}</span>
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between text-[11px] text-slate-400">
                      <span>Placed: {ord.created_at}</span>
                      {ord.prescription_id && (
                        <button
                          type="button"
                          onClick={() => setSection("prescriptions")}
                          className="text-amber-300 hover:text-amber-200 underline flex items-center gap-1 cursor-pointer"
                        >
                          <FileText className="h-3 w-3" /> Review Rx #{ord.prescription_id}
                        </button>
                      )}
                      {ord.delivery_person_name && (
                        <span className="text-cyan-400">Rider: {ord.delivery_person_name}</span>
                      )}
                    </div>

                    {/* Contextual State-Machine Actions */}
                    <div className="flex flex-wrap gap-2 pt-1">
                      {["PLACED", "PRESCRIPTION_VERIFIED"].includes(ord.order_status) && (
                        <button
                          onClick={() =>
                            void runOrderAction(ord.id, () => api.pharmacy.acceptOrder(ord.id), `Order #${ord.id} accepted.`)
                          }
                          disabled={busyOrderId === ord.id}
                          className="px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <Check className="h-3.5 w-3.5" />
                          Accept
                        </button>
                      )}
                      {ord.order_status === "ACCEPTED" && (
                        <button
                          onClick={() =>
                            void runOrderAction(ord.id, () => api.pharmacy.packOrder(ord.id), `Order #${ord.id} packed.`)
                          }
                          disabled={busyOrderId === ord.id}
                          className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <Package className="h-3.5 w-3.5" />
                          Mark Packed
                        </button>
                      )}
                      {ord.order_status === "PREPARING" && (
                        <button
                          onClick={() =>
                            void runOrderAction(
                              ord.id,
                              () => api.pharmacy.dispatchOrder(ord.id),
                              `Order #${ord.id} marked Ready for Pickup.`
                            )
                          }
                          disabled={busyOrderId === ord.id}
                          className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <Truck className="h-3.5 w-3.5" />
                          Ready for Pickup
                        </button>
                      )}
                      {ord.order_status === "DELIVERY_ASSIGNED" && (
                        <button
                          onClick={() =>
                            void runOrderAction(
                              ord.id,
                              () => api.pharmacy.confirmPickup(ord.id),
                              `Confirmed physical pickup for #${ord.id}.`
                            )
                          }
                          disabled={busyOrderId === ord.id}
                          className="px-3.5 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Confirm Picked Up
                        </button>
                      )}
                      {["PLACED", "AWAITING_PRESCRIPTION", "PRESCRIPTION_VERIFIED", "ACCEPTED", "PREPARING"].includes(
                        ord.order_status
                      ) && (
                        <button
                          onClick={() =>
                            void runOrderAction(
                              ord.id,
                              () => api.pharmacy.rejectOrder(ord.id, "Rejected by pharmacy"),
                              `Order #${ord.id} rejected.`
                            )
                          }
                          disabled={busyOrderId === ord.id}
                          className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 hover:border-rose-500/40 text-slate-300 hover:text-rose-300 text-xs font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          Reject
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {section === "prescriptions" && (
          <div className="space-y-4">
            <PharmacistReviewDesk />
          </div>
        )}

        {section === "inventory" && (
          <div className="space-y-4">
            <div className="relative">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                type="text"
                value={searchFilter}
                onChange={(e) => setSearchFilter(e.target.value)}
                placeholder="Search pharmacy inventory by brand, generic, or category..."
                className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-[#0c1220] border border-slate-800 text-xs text-white focus:outline-none focus:border-purple-500"
              />
            </div>

            <div className="bg-[#0c1220] border border-slate-800 rounded-2xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-900/80 text-slate-400 uppercase text-[11px]">
                    <tr>
                      <th className="px-4 py-3">Medicine</th>
                      <th className="px-4 py-3">Generic</th>
                      <th className="px-4 py-3">Unit Price</th>
                      <th className="px-4 py-3">Stock</th>
                      <th className="px-4 py-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {filteredInventory.map((item) => (
                      <tr key={item.medicine_id}>
                        <td className="px-4 py-3 font-semibold text-white">{item.name}</td>
                        <td className="px-4 py-3 text-slate-400">{item.generic_name || ""}</td>
                        <td className="px-4 py-3 font-semibold text-cyan-400">₹{Number(item.unit_price).toFixed(2)}</td>
                        <td className="px-4 py-3">
                          <div className="inline-flex items-center gap-2">
                            <button
                              onClick={() => void handleStockChange(item.medicine_id, item.stock_quantity, -1)}
                              className="p-1 rounded bg-slate-800 hover:bg-slate-700 cursor-pointer"
                            >
                              <Minus className="h-3 w-3" />
                            </button>
                            <span className="font-mono font-bold w-8 text-center">{item.stock_quantity}</span>
                            <button
                              onClick={() => void handleStockChange(item.medicine_id, item.stock_quantity, 1)}
                              className="p-1 rounded bg-slate-800 hover:bg-slate-700 cursor-pointer"
                            >
                              <Plus className="h-3 w-3" />
                            </button>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <button
                            onClick={() => void handleToggleStock(item.medicine_id, item.is_available)}
                            className={`px-2.5 py-1 rounded font-semibold cursor-pointer ${
                              item.is_available
                                ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                                : "bg-rose-500/10 text-rose-400 border border-rose-500/20"
                            }`}
                          >
                            {item.is_available ? "Available" : "Disabled"}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
