"use client";

import React, { useState, useEffect, useCallback } from "react";
import {
  Bike,
  RefreshCw,
  Wallet,
  ArrowLeft,
  CheckCircle2,
  XCircle,
  Package,
  MapPin,
  Clock,
  ShieldCheck,
  AlertTriangle,
  Truck,
  Bell,
  FileText,
  Lock
} from "lucide-react";
import { api } from "@/lib/api";
import { useAuthStore } from "@/store/useAuthStore";
import { useRealtimeSync, RealtimeEvent } from "@/lib/useRealtimeSync";

interface DeliveryPortalViewProps {
  onBackToPortals: () => void;
}

type DeliveryTab = "available" | "active" | "completed" | "rejected" | "earnings";

interface DeliveryOrderItem {
  medicine_id: number;
  medicine_name: string;
  strength?: string;
  dosage_form?: string;
  quantity: number;
}

interface DeliveryOrderRecord {
  id: string;
  order_status: string;
  total_amount?: number;
  delivery_fee?: number;
  delivery_payout?: number;
  delivery_notes?: string | null;
  delivery_address: string;
  pharmacy_name: string;
  pharmacy_address?: string;
  pharmacy_phone?: string;
  customer_name?: string;
  customer_phone?: string;
  created_at?: string;
  updated_at?: string;
  pickup_time?: string | null;
  delivery_time?: string | null;
  proof_of_delivery?: string | null;
  payout_amount?: number;
  payout_status?: string;
  reason?: string;
  rejected_at?: string;
  items?: DeliveryOrderItem[];
}

export function DeliveryPortalView({ onBackToPortals }: DeliveryPortalViewProps) {
  const { user, isSessionRestoring, login, logout } = useAuthStore();
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [activeTab, setActiveTab] = useState<DeliveryTab>("available");
  const [availableOrders, setAvailableOrders] = useState<DeliveryOrderRecord[]>([]);
  const [activeOrders, setActiveOrders] = useState<DeliveryOrderRecord[]>([]);
  const [completedDeliveries, setCompletedDeliveries] = useState<DeliveryOrderRecord[]>([]);
  const [rejectedOrders, setRejectedOrders] = useState<DeliveryOrderRecord[]>([]);
  const [earnings, setEarnings] = useState({
    payout_rate: 75,
    today: 0,
    week: 0,
    month: 0,
    total_earnings: 0,
    total_deliveries: 0,
    pending_payout: 0,
    paid_payout: 0,
    history: [] as Array<Record<string, unknown>>,
  });

  const [isRefreshing, setIsRefreshing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [proofNotes, setProofNotes] = useState<Record<string, string>>({});
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);

  const isAuthorizedDelivery =
    !!user &&
    (user.role === "delivery" ||
      user.active_role === "delivery" ||
      user.role === "admin" ||
      (user.authorized_roles || []).includes("delivery"));

  const fetchDashboard = useCallback(async (showSpinner = false) => {
    if (!isAuthorizedDelivery) return;
    if (showSpinner) setIsRefreshing(true);
    try {
      const res = await api.delivery.getDashboard();
      setAvailableOrders((res.available_orders || []) as unknown as DeliveryOrderRecord[]);
      setActiveOrders((res.active_orders || []) as unknown as DeliveryOrderRecord[]);
      setCompletedDeliveries((res.completed_deliveries || []) as unknown as DeliveryOrderRecord[]);
      setRejectedOrders((res.rejected_orders || []) as unknown as DeliveryOrderRecord[]);
      if (res.earnings) setEarnings(res.earnings);
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to load delivery dashboard.");
    } finally {
      setIsRefreshing(false);
    }
  }, [isAuthorizedDelivery]);

  useEffect(() => {
    if (isAuthorizedDelivery) {
      void fetchDashboard(false);
    }
  }, [isAuthorizedDelivery, fetchDashboard]);

  const handleRealtimeEvent = useCallback((ev: RealtimeEvent) => {
    const et = ev.event_type;
    if (et === "order.ready_for_pickup") {
      setNoticeMsg(`New eligible order #${ev.order_id || ""} is Ready for Pickup.`);
    } else if (et === "order.assigned") {
      setNoticeMsg(`Order #${ev.order_id || ""} assigned.`);
    } else if (et === "order.picked_up") {
      setNoticeMsg(`Pharmacy confirmed physical pickup for #${ev.order_id || ""}.`);
    } else if (et === "order.cancelled") {
      setNoticeMsg(`Order #${ev.order_id || ""} was cancelled.`);
    } else if (et === "delivery.earnings_updated") {
      setNoticeMsg(`Delivery payout recorded for #${ev.order_id || ""}.`);
    }
  }, []);

  const { connectionState } = useRealtimeSync({
    enabled: isAuthorizedDelivery,
    onEvent: handleRealtimeEvent,
    onSync: () => {
      void fetchDashboard(false);
    },
  });

  const handleCredentialSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setIsSigningIn(true);
    try {
      await login(loginEmail.trim(), loginPassword);
      const storeErr = useAuthStore.getState().error;
      if (storeErr) {
        setErrorMsg(storeErr);
      }
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleAccept = async (orderId: string) => {
    setBusyOrderId(orderId);
    setErrorMsg(null);
    try {
      await api.delivery.acceptRun(orderId);
      setNoticeMsg(`Accepted order #${orderId}. Status is now Out for Delivery.`);
      setActiveTab("active");
      await fetchDashboard(false);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "Unable to accept delivery.");
      await fetchDashboard(false);
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleReject = async (orderId: string) => {
    setBusyOrderId(orderId);
    setErrorMsg(null);
    try {
      await api.delivery.rejectRun(orderId, "Declined by delivery partner");
      setNoticeMsg(`Order #${orderId} marked as rejected.`);
      await fetchDashboard(false);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "Unable to reject delivery.");
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleStartTransit = async (orderId: string) => {
    setBusyOrderId(orderId);
    setErrorMsg(null);
    try {
      await api.delivery.markInTransit(orderId);
      setNoticeMsg(`Order #${orderId} marked In Transit.`);
      await fetchDashboard(false);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "Unable to mark in transit.");
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleCompleteDelivery = async (orderId: string) => {
    setBusyOrderId(orderId);
    setErrorMsg(null);
    try {
      const proof = proofNotes[orderId]?.trim() || "Delivered to customer (no OTP required)";
      const res = await api.delivery.completeDelivery(orderId, proof);
      setNoticeMsg(`Order #${orderId} marked Delivered! Payout of ₹${res.payout_amount ?? earnings.payout_rate} recorded.`);
      setProofNotes((prev) => {
        const next = { ...prev };
        delete next[orderId];
        return next;
      });
      await fetchDashboard(false);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "Failed to complete delivery.");
    } finally {
      setBusyOrderId(null);
    }
  };

  if (isSessionRestoring) {
    return (
      <div className="min-h-screen bg-[#070b14] text-slate-100 flex items-center justify-center">
        <div className="flex items-center gap-3 text-slate-400 text-sm">
          <div className="w-5 h-5 border-2 border-cyan-400 border-t-transparent rounded-full animate-spin" />
          <span>Verifying delivery partner session...</span>
        </div>
      </div>
    );
  }

  if (!isAuthorizedDelivery) {
    return (
      <div className="min-h-screen bg-[#070b14] text-slate-100 flex flex-col">
        <header className="border-b border-slate-800/80 bg-[#070b14]/95 px-6 py-3.5 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <button
              onClick={onBackToPortals}
              className="text-slate-400 hover:text-white flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1.5 rounded-lg border border-slate-800 bg-slate-900/60 cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              All portals
            </button>
            <div className="flex items-center gap-2 font-bold text-white">
              <Bike className="h-5 w-5 text-cyan-400" />
              <span>MediApp Delivery Partner</span>
            </div>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-[#0c1220] border border-slate-800 rounded-2xl p-7 text-center shadow-2xl">
            <div className="w-12 h-12 rounded-2xl bg-cyan-500/10 border border-cyan-500/20 flex items-center justify-center mx-auto mb-4 text-cyan-400">
              <Bike className="h-6 w-6" />
            </div>
            <h1 className="text-xl font-bold text-white mb-2">Delivery Partner Sign-In</h1>
            <p className="text-xs text-slate-400 mb-5 leading-relaxed">
              Sign in with the username/email and password assigned by the MediApp Administrator. Only Admin-approved delivery partners can accept and fulfill orders.
            </p>

            {user && !isAuthorizedDelivery && (
              <div className="mb-4 p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs text-left flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">Access Denied for Current Account</p>
                  <p className="text-[11px] text-rose-200/80 mt-0.5">
                    Signed in as {user.email} (role: {user.role}). Only Admin-approved delivery partner accounts may access delivery operations.
                  </p>
                </div>
              </div>
            )}

            {errorMsg && (
              <div className="mb-4 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs text-left">
                {errorMsg}
              </div>
            )}

            <form id="form-delivery-login" onSubmit={handleCredentialSignIn} className="space-y-3 text-left">
              <div>
                <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                  Delivery Username or Email
                </label>
                <input
                  id="input-delivery-email"
                  type="text"
                  required
                  value={loginEmail}
                  onChange={(e) => setLoginEmail(e.target.value)}
                  placeholder="delivery@mediapp.local"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white focus:outline-none focus:border-cyan-500"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                  Password
                </label>
                <input
                  id="input-delivery-password"
                  type="password"
                  required
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  placeholder="Enter assigned password"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white focus:outline-none focus:border-cyan-500"
                />
              </div>
              <button
                id="btn-delivery-signin"
                type="submit"
                disabled={isSigningIn}
                className="w-full py-3 px-4 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-60 text-white font-semibold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <Lock className="h-4 w-4" />
                <span>{isSigningIn ? "Signing In..." : "Sign In to Delivery Portal"}</span>
              </button>
            </form>

            {user && (
              <button
                onClick={() => logout()}
                className="mt-3 w-full py-2 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 text-xs font-medium cursor-pointer"
              >
                Sign out of {user.email}
              </button>
            )}
          </div>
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
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800 hover:border-slate-700 text-xs font-semibold text-slate-300 hover:text-white transition-colors cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              All portals
            </button>
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center text-cyan-400">
                <Bike className="h-4 w-4" />
              </div>
              <div>
                <h1 className="text-sm font-bold text-white leading-tight">Delivery Partner Portal</h1>
                <p className="text-[11px] text-slate-400">
                  {user.full_name} • Live Sync:{" "}
                  <span className={connectionState === "connected" ? "text-emerald-400" : "text-amber-400"}>
                    {connectionState === "connected" ? "Connected" : connectionState}
                  </span>
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              onClick={() => void fetchDashboard(true)}
              disabled={isRefreshing}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800 hover:border-slate-700 text-xs font-semibold text-slate-300 hover:text-white cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`} />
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
        {noticeMsg && (
          <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs font-medium flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Bell className="h-4 w-4 shrink-0" />
              <span>{noticeMsg}</span>
            </div>
            <button onClick={() => setNoticeMsg(null)} className="text-emerald-400 hover:text-white text-xs cursor-pointer">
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

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3.5">
          <div className="bg-[#0c1220] border border-slate-800 rounded-xl p-4">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Available Runs</span>
            <p className="text-2xl font-bold text-white mt-1">{availableOrders.length}</p>
          </div>
          <div className="bg-[#0c1220] border border-slate-800 rounded-xl p-4">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Active Deliveries</span>
            <p className="text-2xl font-bold text-cyan-400 mt-1">{activeOrders.length}</p>
          </div>
          <div className="bg-[#0c1220] border border-slate-800 rounded-xl p-4">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Completed</span>
            <p className="text-2xl font-bold text-emerald-400 mt-1">{earnings.total_deliveries}</p>
          </div>
          <div className="bg-[#0c1220] border border-slate-800 rounded-xl p-4">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Today Earnings</span>
            <p className="text-2xl font-bold text-white mt-1">₹{earnings.today.toFixed(2)}</p>
          </div>
          <div className="bg-[#0c1220] border border-slate-800 rounded-xl p-4">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Total Earnings</span>
            <p className="text-2xl font-bold text-emerald-400 mt-1">₹{earnings.total_earnings.toFixed(2)}</p>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex flex-wrap gap-2 border-b border-slate-800 pb-3">
          {(
            [
              { id: "available", label: `Available Orders (${availableOrders.length})` },
              { id: "active", label: `Active Deliveries (${activeOrders.length})` },
              { id: "completed", label: `Completed Deliveries (${completedDeliveries.length})` },
              { id: "rejected", label: `Rejected Orders (${rejectedOrders.length})` },
              { id: "earnings", label: "Earnings & Payouts" },
            ] as Array<{ id: DeliveryTab; label: string }>
          ).map((t) => (
            <button
              key={t.id}
              onClick={() => setActiveTab(t.id)}
              className={`px-4 py-2 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                activeTab === t.id
                  ? "bg-sky-600 text-white"
                  : "bg-[#0c1220] border border-slate-800 text-slate-400 hover:text-white"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* 1. AVAILABLE ORDERS */}
        {activeTab === "available" && (
          <div className="space-y-4">
            {availableOrders.length === 0 ? (
              <div className="bg-[#0c1220] border border-slate-800 rounded-2xl p-10 text-center text-slate-400 text-sm">
                No Ready for Pickup orders in the pool right now. New orders appear automatically in real time.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {availableOrders.map((ord) => (
                  <div key={ord.id} className="bg-[#0c1220] border border-slate-800 rounded-2xl p-5 space-y-4">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <span className="text-xs font-mono font-bold text-cyan-400">{ord.id}</span>
                        <h3 className="text-base font-bold text-white mt-0.5">{ord.pharmacy_name}</h3>
                        {ord.pharmacy_address && (
                          <p className="text-xs text-slate-400 mt-0.5">{ord.pharmacy_address}</p>
                        )}
                      </div>
                      <span className="px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-xs font-bold">
                        Payout ₹{ord.delivery_payout ?? earnings.payout_rate}
                      </span>
                    </div>

                    <div className="space-y-2 text-xs text-slate-300 bg-slate-900/60 border border-slate-800/80 rounded-xl p-3">
                      <div className="flex items-start gap-2">
                        <MapPin className="h-3.5 w-3.5 text-sky-400 shrink-0 mt-0.5" />
                        <span>
                          <strong className="text-slate-200">Drop-off:</strong> {ord.delivery_address}
                        </span>
                      </div>
                      {ord.delivery_notes && (
                        <div className="flex items-start gap-2">
                          <FileText className="h-3.5 w-3.5 text-amber-400 shrink-0 mt-0.5" />
                          <span>
                            <strong className="text-slate-200">Instructions:</strong> {ord.delivery_notes}
                          </span>
                        </div>
                      )}
                      <div className="flex items-center gap-2">
                        <Clock className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                        <span>Available since: {ord.updated_at || ord.created_at}</span>
                      </div>
                    </div>

                    {ord.items && ord.items.length > 0 && (
                      <div className="text-xs">
                        <p className="text-slate-400 font-semibold mb-1.5 flex items-center gap-1.5">
                          <Package className="h-3.5 w-3.5" />
                          Items ({ord.items.length})
                        </p>
                        <ul className="space-y-1 text-slate-300">
                          {ord.items.map((it, idx) => (
                            <li key={idx} className="flex justify-between">
                              <span>
                                {it.medicine_name} {it.strength || ""}
                              </span>
                              <span className="font-mono text-slate-400">x{it.quantity}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <div className="flex gap-2.5 pt-1">
                      <button
                        onClick={() => void handleAccept(ord.id)}
                        disabled={busyOrderId === ord.id}
                        className="flex-1 py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        Accept Delivery
                      </button>
                      <button
                        onClick={() => void handleReject(ord.id)}
                        disabled={busyOrderId === ord.id}
                        className="py-2.5 px-3.5 rounded-xl bg-slate-900 hover:bg-rose-950/60 border border-slate-700 hover:border-rose-500/40 text-slate-300 hover:text-rose-300 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <XCircle className="h-4 w-4" />
                        Reject
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 2. ACTIVE DELIVERIES */}
        {activeTab === "active" && (
          <div className="space-y-4">
            {activeOrders.length === 0 ? (
              <div className="bg-[#0c1220] border border-slate-800 rounded-2xl p-10 text-center text-slate-400 text-sm">
                You have no active deliveries. Accept an available order to begin.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {activeOrders.map((ord) => (
                  <div key={ord.id} className="bg-[#0c1220] border border-cyan-500/30 rounded-2xl p-5 space-y-4">
                    <div className="flex items-start justify-between">
                      <div>
                        <span className="text-xs font-mono font-bold text-cyan-400">{ord.id}</span>
                        <h3 className="text-base font-bold text-white mt-0.5">{ord.pharmacy_name}</h3>
                        <p className="text-xs text-slate-400">{ord.pharmacy_address}</p>
                      </div>
                      <span className="px-2.5 py-1 rounded-lg bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 text-xs font-semibold">
                        {ord.order_status}
                      </span>
                    </div>

                    <div className="space-y-2 text-xs text-slate-300 bg-slate-900/60 border border-slate-800 rounded-xl p-3">
                      <p>
                        <strong className="text-slate-200">Customer:</strong> {ord.customer_name}{" "}
                        {ord.customer_phone ? `(${ord.customer_phone})` : ""}
                      </p>
                      <p>
                        <strong className="text-slate-200">Drop-off Address:</strong> {ord.delivery_address}
                      </p>
                      {ord.delivery_notes && (
                        <p>
                          <strong className="text-slate-200">Notes:</strong> {ord.delivery_notes}
                        </p>
                      )}
                      {ord.pickup_time && (
                        <p className="text-emerald-400">
                          <strong>Pharmacy Pickup Confirmed:</strong> {ord.pickup_time}
                        </p>
                      )}
                    </div>

                    <input
                      type="text"
                      value={proofNotes[ord.id] || ""}
                      onChange={(e) => setProofNotes((prev) => ({ ...prev, [ord.id]: e.target.value }))}
                      placeholder="Optional delivery note (e.g. Left at reception)"
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
                    />

                    <div className="flex flex-wrap gap-2.5">
                      {ord.order_status !== "IN_TRANSIT" && (
                        <button
                          onClick={() => void handleStartTransit(ord.id)}
                          disabled={busyOrderId === ord.id}
                          className="py-2.5 px-3.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <Truck className="h-4 w-4" />
                          Mark In Transit
                        </button>
                      )}
                      <button
                        onClick={() => void handleCompleteDelivery(ord.id)}
                        disabled={busyOrderId === ord.id}
                        className="flex-1 py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        Mark Delivered (No OTP)
                      </button>
                      {ord.order_status === "DELIVERY_ASSIGNED" && (
                        <button
                          onClick={() => void handleReject(ord.id)}
                          disabled={busyOrderId === ord.id}
                          className="py-2.5 px-3 rounded-xl bg-slate-900 border border-slate-700 hover:border-rose-500/40 text-slate-300 hover:text-rose-300 text-xs font-semibold cursor-pointer"
                        >
                          Release
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 3. COMPLETED DELIVERIES */}
        {activeTab === "completed" && (
          <div className="bg-[#0c1220] border border-slate-800 rounded-2xl overflow-hidden">
            {completedDeliveries.length === 0 ? (
              <div className="p-10 text-center text-slate-400 text-sm">No completed deliveries recorded yet.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-900/80 text-slate-400 uppercase text-[11px]">
                    <tr>
                      <th className="px-4 py-3">Order ID</th>
                      <th className="px-4 py-3">Pharmacy</th>
                      <th className="px-4 py-3">Drop-off Address</th>
                      <th className="px-4 py-3">Delivered At</th>
                      <th className="px-4 py-3">Payout</th>
                      <th className="px-4 py-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {completedDeliveries.map((d) => (
                      <tr key={d.id} className="hover:bg-slate-900/40">
                        <td className="px-4 py-3 font-mono font-semibold text-cyan-400">{d.id}</td>
                        <td className="px-4 py-3 text-slate-200">{d.pharmacy_name}</td>
                        <td className="px-4 py-3 text-slate-400">{d.delivery_address}</td>
                        <td className="px-4 py-3 text-slate-400">{d.delivery_time || d.updated_at}</td>
                        <td className="px-4 py-3 font-semibold text-emerald-400">₹{(d.payout_amount ?? 0).toFixed(2)}</td>
                        <td className="px-4 py-3">
                          <span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-semibold">
                            {d.payout_status || "pending"}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* 4. REJECTED ORDERS */}
        {activeTab === "rejected" && (
          <div className="bg-[#0c1220] border border-slate-800 rounded-2xl overflow-hidden">
            {rejectedOrders.length === 0 ? (
              <div className="p-10 text-center text-slate-400 text-sm">No rejected orders.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-900/80 text-slate-400 uppercase text-[11px]">
                    <tr>
                      <th className="px-4 py-3">Order ID</th>
                      <th className="px-4 py-3">Pharmacy</th>
                      <th className="px-4 py-3">Reason</th>
                      <th className="px-4 py-3">Rejected At</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {rejectedOrders.map((r) => (
                      <tr key={r.id}>
                        <td className="px-4 py-3 font-mono font-semibold text-rose-400">{r.id}</td>
                        <td className="px-4 py-3 text-slate-200">{r.pharmacy_name}</td>
                        <td className="px-4 py-3 text-slate-400">{r.reason}</td>
                        <td className="px-4 py-3 text-slate-400">{r.rejected_at}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* 5. EARNINGS & PAYOUTS */}
        {activeTab === "earnings" && (
          <div className="space-y-5">
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3.5">
              <div className="bg-[#0c1220] border border-slate-800 rounded-xl p-4">
                <span className="text-[11px] text-slate-400 uppercase font-semibold">Rate / Order</span>
                <p className="text-xl font-bold text-white mt-1">₹{earnings.payout_rate.toFixed(2)}</p>
              </div>
              <div className="bg-[#0c1220] border border-slate-800 rounded-xl p-4">
                <span className="text-[11px] text-slate-400 uppercase font-semibold">Today</span>
                <p className="text-xl font-bold text-emerald-400 mt-1">₹{earnings.today.toFixed(2)}</p>
              </div>
              <div className="bg-[#0c1220] border border-slate-800 rounded-xl p-4">
                <span className="text-[11px] text-slate-400 uppercase font-semibold">This Week</span>
                <p className="text-xl font-bold text-emerald-400 mt-1">₹{earnings.week.toFixed(2)}</p>
              </div>
              <div className="bg-[#0c1220] border border-slate-800 rounded-xl p-4">
                <span className="text-[11px] text-slate-400 uppercase font-semibold">This Month</span>
                <p className="text-xl font-bold text-emerald-400 mt-1">₹{earnings.month.toFixed(2)}</p>
              </div>
              <div className="bg-[#0c1220] border border-slate-800 rounded-xl p-4">
                <span className="text-[11px] text-slate-400 uppercase font-semibold">Pending Payout</span>
                <p className="text-xl font-bold text-amber-400 mt-1">₹{earnings.pending_payout.toFixed(2)}</p>
              </div>
              <div className="bg-[#0c1220] border border-slate-800 rounded-xl p-4">
                <span className="text-[11px] text-slate-400 uppercase font-semibold">Paid Payout</span>
                <p className="text-xl font-bold text-cyan-400 mt-1">₹{earnings.paid_payout.toFixed(2)}</p>
              </div>
            </div>

            <div className="bg-[#0c1220] border border-slate-800 rounded-2xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-800 flex items-center gap-2">
                <Wallet className="h-4 w-4 text-emerald-400" />
                <h3 className="text-sm font-bold text-white">Authoritative Payout History</h3>
              </div>
              {earnings.history.length === 0 ? (
                <div className="p-8 text-center text-slate-400 text-xs">
                  Complete deliveries to generate verified payout records.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-900/80 text-slate-400 uppercase text-[11px]">
                      <tr>
                        <th className="px-4 py-3">Order ID</th>
                        <th className="px-4 py-3">Pharmacy</th>
                        <th className="px-4 py-3">Amount</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3">Earned At</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80">
                      {earnings.history.map((h, idx) => (
                        <tr key={idx}>
                          <td className="px-4 py-3 font-mono font-semibold text-cyan-400">{String(h.order_id)}</td>
                          <td className="px-4 py-3 text-slate-200">{String(h.pharmacy_name)}</td>
                          <td className="px-4 py-3 font-semibold text-emerald-400">₹{Number(h.amount || 0).toFixed(2)}</td>
                          <td className="px-4 py-3 text-amber-300">{String(h.payout_status)}</td>
                          <td className="px-4 py-3 text-slate-400">{String(h.earned_at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
