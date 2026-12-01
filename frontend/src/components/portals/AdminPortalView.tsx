"use client";

import React, { useState, useEffect } from "react";
import {
  Shield,
  RefreshCw,
  Plus,
  ShoppingCart,
  Store,
  ArrowLeft,
  X,
  MapPin,
  CheckCircle2,
  AlertCircle
} from "lucide-react";
import { api } from "@/lib/api";
import { useAuthStore } from "@/store/useAuthStore";

interface AdminPortalViewProps {
  onBackToPortals: () => void;
}

interface PharmacyShop {
  id: string;
  name: string;
  location: string;
  orders_count: number;
  gps: string;
  is_online: boolean;
  status: "active" | "inactive";
}

export function AdminPortalView({ onBackToPortals }: AdminPortalViewProps) {
  const { user, logout } = useAuthStore();
  const [stats, setStats] = useState({
    live_orders: 0,
    order_revenue: 0,
    active_pharmacies: 0,
    total_pharmacies: 0,
    pending: 0,
    order_breakdown: {} as Record<string, number>,
  });
  const [financials, setFinancials] = useState<{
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
  } | null>(null);
  const [commRateInput, setCommRateInput] = useState("12.0");
  const [delivPayoutInput, setDelivPayoutInput] = useState("30.0");
  const [payoutFeedback, setPayoutFeedback] = useState<string | null>(null);

  const handleGoogleSignIn = async () => {
    try {
      const origin = typeof window !== "undefined" ? window.location.origin : "http://localhost:3000";
      const res = await api.auth.getGoogleUrl(origin, "admin");
      if (res && res.url) {
        window.location.href = res.url;
      }
    } catch (e) {
      console.error("Google Auth error:", e);
    }
  };

  const [pharmacies, setPharmacies] = useState<PharmacyShop[]>([]);

  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);
  const [newShopName, setNewShopName] = useState("");
  const [newShopLocation, setNewShopLocation] = useState("");
  const [newShopGps, setNewShopGps] = useState("");

  const refreshData = async (showIndicator = false) => {
    if (showIndicator) setIsRefreshing(true);
    try {
      const [statsRes, finRes] = await Promise.allSettled([
        api.admin.getAnalytics(),
        api.admin.getFinancials(),
      ]);
      if (statsRes.status === "fulfilled" && statsRes.value?.metrics) {
        const m = statsRes.value.metrics as Record<string, unknown>;
        const pharmBreakdown = (m.pharmacy_breakdown || {}) as Record<string, number>;
        setStats({
          live_orders: Number(m.total_orders || 0),
          order_revenue: Number(m.total_revenue || 0),
          active_pharmacies: Number(pharmBreakdown.approved || 0),
          total_pharmacies: Number(m.total_pharmacies || 0),
          pending: Number(m.low_stock_alerts || 0),
          order_breakdown: (m.order_breakdown || {}) as Record<string, number>,
        });
      }
      if (finRes.status === "fulfilled" && finRes.value) {
        setFinancials(finRes.value);
        if (finRes.value.settings) {
          setCommRateInput(String(finRes.value.settings.commission_rate_pct));
          setDelivPayoutInput(String(finRes.value.settings.delivery_payout_per_order));
        }
        if (finRes.value.pharmacy_analytics) {
          setPharmacies(
            finRes.value.pharmacy_analytics.map((p) => ({
              id: String(p.recipient_id),
              name: p.name,
              location: p.city || "Bengaluru",
              orders_count: p.total_orders,
              gps: "Verified",
              is_online: true,
              status: "active",
            }))
          );
        }
      }
    } catch {
      // Keep state
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleSimulatePayout = async (
    recipientType: "pharmacy" | "delivery",
    recipientId: number,
    action: "approve" | "pay"
  ) => {
    setPayoutFeedback(null);
    try {
      const res = await api.admin.simulatePayout({
        recipient_type: recipientType,
        recipient_id: recipientId,
        action,
      });
      setPayoutFeedback(
        `Simulated ${action.toUpperCase()} completed: Ref ${String(res.payout?.payout_reference || "")} (₹${Number(res.payout?.amount || 0).toFixed(2)})`
      );
      await refreshData(false);
    } catch (err: unknown) {
      setPayoutFeedback(err instanceof Error ? err.message : "Payout simulation failed.");
    }
  };

  const handleSaveFinancialSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setPayoutFeedback(null);
    try {
      const res = await api.admin.updateFinancialSettings({
        commission_rate_pct: parseFloat(commRateInput),
        delivery_payout_per_order: parseFloat(delivPayoutInput),
      });
      setPayoutFeedback(
        `Saved DEMO settings: Commission ${res.settings.commission_rate_pct}% | Delivery Payout ₹${res.settings.delivery_payout_per_order}/order`
      );
      await refreshData(false);
    } catch (err: unknown) {
      setPayoutFeedback(err instanceof Error ? err.message : "Failed to save financial settings.");
    }
  };

  useEffect(() => {
    queueMicrotask(() => {
      void refreshData(false);
    });
  }, []);

  const handleToggleStatus = (id: string) => {
    setPharmacies(prev =>
      prev.map(p => {
        if (p.id === id) {
          const newStatus = p.status === "active" ? "inactive" : "active";
          return {
            ...p,
            status: newStatus,
            is_online: newStatus === "active"
          };
        }
        return p;
      })
    );
  };

  const handleRemovePharmacy = (id: string) => {
    setPharmacies(prev => prev.filter(p => p.id !== id));
  };

  const handleAddPharmacy = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newShopName.trim()) return;

    const newShop: PharmacyShop = {
      id: "s" + Math.random().toString(36).substring(2, 9),
      name: newShopName.trim(),
      location: newShopLocation.trim() || "Bengaluru",
      orders_count: 0,
      gps: newShopGps.trim() || "12.971,77.594",
      is_online: true,
      status: "active"
    };

    setPharmacies(prev => [newShop, ...prev]);
    setShowAddModal(false);
    setNewShopName("");
    setNewShopLocation("");
    setNewShopGps("");
  };

  const activeCount = pharmacies.filter(p => p.status === "active").length;

  return (
    <div className="relative min-h-screen bg-[#070b14] text-slate-100 flex flex-col justify-between overflow-x-hidden selection:bg-rose-500 selection:text-white">
      {/* Top Header */}
      <header className="relative z-10 w-full max-w-7xl mx-auto px-6 sm:px-8 py-5 flex items-center justify-between border-b border-slate-800/40">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <Shield className="h-6 w-6 text-rose-500 fill-rose-500/20 stroke-[2.2]" />
            <span className="text-xl font-bold tracking-tight text-white font-heading">
              Medi <span className="text-rose-500">App</span>
            </span>
          </div>
          <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold tracking-wider uppercase bg-rose-950/80 text-rose-400 border border-rose-800/50">
            ADMIN
          </span>
        </div>

        <div className="flex items-center gap-3 sm:gap-4 text-xs">
          {user?.email ? (
            <div className="flex items-center gap-3">
              <span className="text-slate-300 font-semibold">{user.email}</span>
              <button
                onClick={() => logout()}
                className="text-rose-400 font-semibold hover:underline cursor-pointer"
              >
                Sign out
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2.5">
              <button
                id="btn-admin-google-signin"
                onClick={handleGoogleSignIn}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700/80 hover:border-slate-600 text-slate-200 hover:text-white text-xs font-semibold transition-all cursor-pointer shadow-xs"
                title="Sign in with Hospital Admin Google Account"
              >
                <svg className="h-3.5 w-3.5 shrink-0" viewBox="0 0 24 24">
                  <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                  <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                  <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                  <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
                </svg>
                <span>Google Sign-In</span>
              </button>
              <button
                onClick={onBackToPortals}
                className="text-rose-400 font-semibold hover:underline cursor-pointer"
              >
                Sign out
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Main Container */}
      <main className="relative z-10 flex-1 w-full max-w-5xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-7">
        {/* Subtitle & Refresh */}
        <div className="flex items-center justify-between">
          <span className="text-xs text-slate-400">
            Live feed from backend store
          </span>
          <button
            onClick={() => void refreshData(true)}
            className="px-3.5 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs flex items-center gap-1.5 transition-all shadow-md shadow-rose-600/20 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>
        </div>

        {/* 4 Metric KPI Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <div className="bg-[#0b1220] border border-slate-800/80 rounded-2xl p-4 sm:p-5 flex items-start justify-between">
            <div>
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-1">
                LIVE ORDERS
              </span>
              <span className="text-2xl sm:text-3xl font-extrabold text-white">
                {stats.live_orders}
              </span>
            </div>
            <ShoppingCart className="h-5 w-5 text-cyan-500 mt-1" />
          </div>

          <div className="bg-[#0b1220] border border-slate-800/80 rounded-2xl p-4 sm:p-5 flex items-start justify-between">
            <div>
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-1">
                ORDER REVENUE
              </span>
              <span className="text-2xl sm:text-3xl font-extrabold text-white">
                ₹{stats.order_revenue.toLocaleString()}
              </span>
            </div>
            <ShoppingCart className="h-5 w-5 text-emerald-500 mt-1" />
          </div>

          <div className="bg-[#0b1220] border border-slate-800/80 rounded-2xl p-4 sm:p-5 flex items-start justify-between">
            <div>
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-1">
                PHARMACIES
              </span>
              <span className="text-2xl sm:text-3xl font-extrabold text-white">
                {activeCount}/{pharmacies.length}
              </span>
            </div>
            <Store className="h-5 w-5 text-purple-400 mt-1" />
          </div>

          <div className="bg-[#0b1220] border border-slate-800/80 rounded-2xl p-4 sm:p-5 flex items-start justify-between">
            <div>
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-1">
                PENDING
              </span>
              <span className="text-2xl sm:text-3xl font-extrabold text-white">
                {stats.pending}
              </span>
            </div>
            <Shield className="h-5 w-5 text-rose-500 mt-1" />
          </div>
        </div>

        {/* DEMO / SIMULATED FINANCIALS & PARTNER PAYOUTS */}
        {financials && (
          <div className="space-y-5">
            <div className="bg-[#0b1220] border border-slate-800/80 rounded-2xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-white">DEMO / SIMULATED FINANCIALS</h3>
                  <p className="text-[11px] text-slate-400">
                    Database-derived payments, platform commission, partner earnings, and simulated payouts (no real transfers).
                  </p>
                </div>
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase bg-amber-500/10 text-amber-400 border border-amber-500/30">
                  SIMULATED LEDGER
                </span>
              </div>

              {payoutFeedback && (
                <div className="p-3 rounded-xl bg-cyan-500/10 border border-cyan-500/30 text-xs text-cyan-300 font-medium">
                  {payoutFeedback}
                </div>
              )}

              {/* Order Status Breakdown */}
              <div className="flex flex-wrap gap-2 text-[11px]">
                {Object.entries(stats.order_breakdown || {}).map(([k, v]) => (
                  <span key={k} className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-slate-300 font-mono">
                    {k}: <strong className="text-white">{v}</strong>
                  </span>
                ))}
              </div>

              {/* Financial KPI Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-slate-900/70 border border-slate-800">
                  <span className="text-[10px] uppercase text-slate-400 block">Payments Received</span>
                  <span className="text-base font-bold text-emerald-400">₹{financials.summary.customer_payments_received.toFixed(2)}</span>
                  <span className="text-[10px] text-slate-500 block">
                    {financials.summary.total_payment_attempts ?? (financials.summary.successful_payments_count + financials.summary.failed_payments_count)} attempts · {financials.summary.successful_payments_count} ok / {financials.summary.failed_payments_count} fail / {financials.summary.cancelled_payments_count ?? 0} cancel
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-slate-900/70 border border-slate-800">
                  <span className="text-[10px] uppercase text-slate-400 block">Gross Medicine Sales</span>
                  <span className="text-base font-bold text-white">₹{financials.summary.gross_medicine_sales.toFixed(2)}</span>
                  <span className="text-[10px] text-slate-500 block">Refunds: ₹{financials.summary.refunds_amount.toFixed(2)}</span>
                </div>
                <div className="p-3 rounded-xl bg-slate-900/70 border border-slate-800">
                  <span className="text-[10px] uppercase text-slate-400 block">Platform Commission</span>
                  <span className="text-base font-bold text-cyan-400">₹{financials.summary.platform_commission_revenue.toFixed(2)}</span>
                </div>
                <div className="p-3 rounded-xl bg-slate-900/70 border border-slate-800">
                  <span className="text-[10px] uppercase text-slate-400 block">Pharmacy + Delivery Net</span>
                  <span className="text-base font-bold text-purple-400">
                    ₹{(financials.summary.pharmacy_net_earnings + financials.summary.delivery_partner_earnings).toFixed(2)}
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-slate-900/70 border border-slate-800">
                  <span className="text-[10px] uppercase text-slate-400 block">Pending / Paid Payouts</span>
                  <span className="text-base font-bold text-amber-400">
                    ₹{financials.summary.pending_payouts.toFixed(2)} / ₹{financials.summary.completed_payouts.toFixed(2)}
                  </span>
                </div>
              </div>

              {/* Configurable Commission & Delivery Payout Settings */}
              <form onSubmit={handleSaveFinancialSettings} className="flex flex-wrap items-end gap-3 pt-2 border-t border-slate-800/80 text-xs">
                <div>
                  <label className="text-[10px] uppercase text-slate-400 block mb-1">Commission % (DEMO)</label>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    max="50"
                    value={commRateInput}
                    onChange={(e) => setCommRateInput(e.target.value)}
                    className="w-28 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white"
                  />
                </div>
                <div>
                  <label className="text-[10px] uppercase text-slate-400 block mb-1">Delivery Payout / Order (INR)</label>
                  <input
                    type="number"
                    step="1"
                    min="0"
                    max="5000"
                    value={delivPayoutInput}
                    onChange={(e) => setDelivPayoutInput(e.target.value)}
                    className="w-36 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white"
                  />
                </div>
                <button type="submit" className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-semibold cursor-pointer border border-slate-700">
                  Save Settings
                </button>
              </form>
            </div>

            {/* Pharmacy-wise Earnings & Simulated Payouts */}
            <div className="bg-[#0b1220] border border-slate-800/80 rounded-2xl p-5 space-y-3 text-xs">
              <div className="font-bold text-white text-sm">Pharmacy Partner Payouts (DEMO)</div>
              <div className="divide-y divide-slate-800/80">
                {financials.pharmacy_analytics.map((p) => (
                  <div key={p.recipient_id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-bold text-white">{p.name}</div>
                      <div className="text-[11px] text-slate-400">
                        Orders: {p.total_orders} · Gross: ₹{p.gross_sales.toFixed(2)} · Net: ₹{p.net_earnings.toFixed(2)}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-amber-400 font-semibold">Pending: ₹{p.pending_payout.toFixed(2)}</span>
                      <span className="font-mono text-emerald-400">Paid: ₹{p.paid_payout.toFixed(2)}</span>
                      <button
                        type="button"
                        disabled={p.pending_payout <= 0}
                        onClick={() => handleSimulatePayout("pharmacy", p.recipient_id, "pay")}
                        className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-800 disabled:text-slate-500 text-white font-bold cursor-pointer"
                      >
                        Simulate Payout
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Delivery Partner Earnings & Simulated Payouts */}
            <div className="bg-[#0b1220] border border-slate-800/80 rounded-2xl p-5 space-y-3 text-xs">
              <div className="font-bold text-white text-sm">Delivery Partner Payouts (DEMO)</div>
              <div className="divide-y divide-slate-800/80">
                {financials.delivery_analytics.map((d) => (
                  <div key={d.recipient_id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-bold text-white">{d.name}</div>
                      <div className="text-[11px] text-slate-400">
                        Completed: {d.completed_deliveries} · Total Earned: ₹{d.total_earnings.toFixed(2)}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-amber-400 font-semibold">Pending: ₹{d.pending_payout.toFixed(2)}</span>
                      <span className="font-mono text-emerald-400">Paid: ₹{d.paid_payout.toFixed(2)}</span>
                      <button
                        type="button"
                        disabled={d.pending_payout <= 0}
                        onClick={() => handleSimulatePayout("delivery", d.recipient_id, "pay")}
                        className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-800 disabled:text-slate-500 text-white font-bold cursor-pointer"
                      >
                        Simulate Payout
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            {/* Payment Method Breakdown */}
            {financials.payment_method_breakdown && financials.payment_method_breakdown.length > 0 && (
              <div className="bg-[#0b1220] border border-slate-800/80 rounded-2xl p-5 space-y-2.5 text-xs">
                <div className="font-bold text-white text-sm">Payment Method Breakdown (Simulated)</div>
                <div className="flex flex-wrap gap-2">
                  {financials.payment_method_breakdown.map((pm) => (
                    <div key={pm.method} className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 flex items-center gap-3">
                      <span className="font-semibold text-sky-400">{pm.method}</span>
                      <span className="text-slate-400">{pm.count} txns</span>
                      <span className="font-mono font-bold text-emerald-400">₹{Number(pm.success_amount || 0).toFixed(2)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Simulated Payment Transactions Table */}
            {financials.transactions && financials.transactions.length > 0 && (
              <div className="bg-[#0b1220] border border-slate-800/80 rounded-2xl p-5 space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <div className="font-bold text-white text-sm">Simulated Payment Transactions</div>
                  <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 font-bold">
                    SIMULATED PAYMENT — NO REAL MONEY
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-800 text-[10px] uppercase text-slate-400">
                        <th className="py-2 pr-3">Txn Ref</th>
                        <th className="py-2 pr-3">Order ID</th>
                        <th className="py-2 pr-3">Customer</th>
                        <th className="py-2 pr-3">Method</th>
                        <th className="py-2 pr-3">Amount</th>
                        <th className="py-2 pr-3">Status</th>
                        <th className="py-2">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {financials.transactions.slice(0, 25).map((tx) => (
                        <tr key={tx.id} className="hover:bg-slate-900/50">
                          <td className="py-2 pr-3 font-mono text-white font-semibold">{tx.transaction_reference}</td>
                          <td className="py-2 pr-3 font-mono text-slate-300">{tx.order_id}</td>
                          <td className="py-2 pr-3 text-slate-300">{tx.customer_name || tx.customer_email}</td>
                          <td className="py-2 pr-3 text-sky-400 font-semibold">{tx.payment_method}</td>
                          <td className="py-2 pr-3 font-mono font-bold text-white">₹{Number(tx.amount || 0).toFixed(2)}</td>
                          <td className="py-2 pr-3">
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                              tx.status === "success"
                                ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/30"
                                : "bg-rose-500/15 text-rose-400 border border-rose-500/30"
                            }`}>
                              {tx.status}
                            </span>
                          </td>
                          <td className="py-2 text-slate-400 text-[11px]">{new Date(tx.created_at).toLocaleString()}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* SECTION: Pharmacies Management */}
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-sm font-bold text-white">
              Pharmacies <span className="text-xs text-slate-400 font-normal">includes newly registered partner shops</span>
            </span>
            <button
              onClick={() => setShowAddModal(true)}
              className="px-3.5 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs flex items-center gap-1 transition-all shadow-md shadow-rose-600/20 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5 stroke-[3]" />
              <span>Add pharmacy</span>
            </button>
          </div>

          {/* List of Pharmacies */}
          <div className="bg-[#0b1220] border border-slate-800 rounded-2xl divide-y divide-slate-800/80 overflow-hidden shadow-xl">
            {pharmacies.map((shop) => (
              <div
                key={shop.id}
                className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs hover:bg-[#0e1628] transition-colors"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-sm text-white">
                      {shop.name}
                    </span>
                    {shop.is_online ? (
                      <span className="text-[10px] font-semibold text-emerald-400">online</span>
                    ) : (
                      <span className="text-[10px] font-semibold text-slate-500">(inactive) · offline</span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    {shop.location} · {shop.orders_count} orders · GPS: {shop.gps} · <span className="text-slate-500">id: {shop.id}</span>
                  </div>
                </div>

                <div className="flex items-center gap-2 self-end sm:self-auto">
                  <button
                    onClick={() => handleToggleStatus(shop.id)}
                    className="px-3 py-1 rounded-lg bg-slate-900 border border-slate-800 hover:bg-slate-800 text-slate-300 font-medium text-xs cursor-pointer transition-colors"
                  >
                    {shop.status === "active" ? "Deactivate" : "Activate"}
                  </button>
                  <button
                    onClick={() => handleRemovePharmacy(shop.id)}
                    className="px-3 py-1 rounded-lg bg-rose-950/40 border border-rose-900/50 hover:bg-rose-900/50 text-rose-400 font-medium text-xs cursor-pointer transition-colors"
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </main>

      {/* Add Pharmacy Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-xs">
          <div className="bg-[#0b1220] border border-slate-800 rounded-2xl p-6 w-full max-w-md space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base text-white">Add Partner Pharmacy</h3>
              <button
                onClick={() => setShowAddModal(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleAddPharmacy} className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-400 mb-1 font-medium">Pharmacy Name</label>
                <input
                  type="text"
                  required
                  value={newShopName}
                  onChange={(e) => setNewShopName(e.target.value)}
                  placeholder="e.g. MedPlus Clinic"
                  className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-white outline-none focus:border-rose-500"
                />
              </div>

              <div>
                <label className="block text-slate-400 mb-1 font-medium">Address / Area</label>
                <input
                  type="text"
                  value={newShopLocation}
                  onChange={(e) => setNewShopLocation(e.target.value)}
                  placeholder="e.g. Koramangala 5th Block, Bengaluru"
                  className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-white outline-none focus:border-rose-500"
                />
              </div>

              <div>
                <label className="block text-slate-400 mb-1 font-medium">GPS Coordinates</label>
                <input
                  type="text"
                  value={newShopGps}
                  onChange={(e) => setNewShopGps(e.target.value)}
                  placeholder="e.g. 12.935, 77.614"
                  className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-white outline-none focus:border-rose-500"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 rounded-xl bg-slate-900 text-slate-400 hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold cursor-pointer"
                >
                  Add Shop
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Fixed Bottom-Left Navigation Pill */}
      <button
        onClick={onBackToPortals}
        className="fixed bottom-6 left-6 z-50 inline-flex items-center gap-2 px-3.5 py-2 rounded-full bg-slate-900/90 hover:bg-slate-800 border border-slate-800 text-xs font-semibold text-slate-300 hover:text-white shadow-xl backdrop-blur-md transition-all cursor-pointer"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        <span>All portals</span>
      </button>

      {/* Footer */}
      <footer className="relative z-10 w-full py-5 text-center text-[11px] text-slate-600 border-t border-slate-800/40">
        MediApp Administrative Command &amp; Network Health Console
      </footer>
    </div>
  );
}
