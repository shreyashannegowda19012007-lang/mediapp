"use client";

import React, { useState, useEffect, useCallback } from "react";
import {
  Shield,
  RefreshCw,
  Plus,
  ShoppingCart,
  Store,
  ArrowLeft,
  X,
  CheckCircle2,
  AlertTriangle,
  Bike,
  FileText,
  KeyRound,
  Lock,
  Bell,
  Users
} from "lucide-react";
import { api } from "@/lib/api";
import { useAuthStore } from "@/store/useAuthStore";
import { useRealtimeSync, RealtimeEvent } from "@/lib/useRealtimeSync";

interface AdminPortalViewProps {
  onBackToPortals: () => void;
}

type AdminTab = "analytics" | "orders" | "pharmacies" | "delivery" | "audit";

export function AdminPortalView({ onBackToPortals }: AdminPortalViewProps) {
  const { user, login, logout } = useAuthStore();
  const isAdmin = !!user && user.role === "admin";
  const [financials, setFinancials] = useState<{
    settings: { commission_rate_pct: number; delivery_payout_per_order: number };
    summary: {
      customer_payments_received: number;
      successful_payments_count: number;
      failed_payments_count: number;
      refunds_amount: number;
      refunds_count: number;
      gross_medicine_sales: number;
      platform_commission_revenue: number;
      pharmacy_net_earnings: number;
      delivery_partner_earnings: number;
      pending_payouts: number;
      completed_payouts: number;
    };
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

  // Admin credential login state (Single Admin, no Google login)
  const [loginUsername, setLoginUsername] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  const [activeTab, setActiveTab] = useState<AdminTab>("analytics");
  const [timeframe, setTimeframe] = useState<string>("all");
  const [metrics, setMetrics] = useState<Record<string, unknown>>({});
  const [pharmacyPerformance, setPharmacyPerformance] = useState<Array<{ id: number; name: string; status: string; orders_count: number; sales_amount: number }>>([]);
  const [pharmacies, setPharmacies] = useState<Array<Record<string, unknown>>>([]);
  const [deliveryPartners, setDeliveryPartners] = useState<Array<Record<string, unknown>>>([]);
  const [orders, setOrders] = useState<Array<Record<string, unknown>>>([]);
  const [auditLogs, setAuditLogs] = useState<Array<Record<string, unknown>>>([]);
  const [selectedOrder, setSelectedOrder] = useState<Record<string, unknown> | null>(null);

  const [isRefreshing, setIsRefreshing] = useState(false);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Register Pharmacy form
  const [showAddPharmacy, setShowAddPharmacy] = useState(false);
  const [newPharm, setNewPharm] = useState({
    name: "",
    address: "",
    city: "Bengaluru",
    pincode: "560001",
    phone: "",
    email: "",
    license_number: "",
    password: "",
  });

  // Reset Pharmacy Password modal
  const [resetTarget, setResetTarget] = useState<{ id: number; name: string } | null>(null);
  const [resetPasswordVal, setResetPasswordVal] = useState("");

  // Register Delivery Partner form & Reset Password
  const [showAddDelivery, setShowAddDelivery] = useState(false);
  const [newDelivery, setNewDelivery] = useState({
    full_name: "",
    email: "",
    phone: "",
    vehicle_type: "Two-Wheeler",
    vehicle_number: "",
    driving_license: "",
    password: "",
    status: "approved" as "approved" | "pending",
  });
  const [resetDeliveryTarget, setResetDeliveryTarget] = useState<{ id: number; name: string } | null>(null);
  const [resetDeliveryPasswordVal, setResetDeliveryPasswordVal] = useState("");

  // Configurable Payout Rate
  const [payoutRateInput, setPayoutRateInput] = useState("75");

  // Order Intervention
  const [interveneTarget, setInterveneTarget] = useState("CANCELLED");
  const [interveneReason, setInterveneReason] = useState("");

  const fetchAllAdminData = useCallback(async (showSpinner = false) => {
    if (!isAdmin) return;
    if (showSpinner) setIsRefreshing(true);
    try {
      const [analyticsRes, pharmRes, delivRes, ordersRes, auditRes, finRes] = await Promise.all([
        api.admin.getAnalytics(timeframe),
        api.admin.getPharmacies(),
        api.admin.getDeliveryPartners(),
        api.admin.getOrders(),
        api.admin.getAuditLogs(),
        api.admin.getFinancials().catch(() => null),
      ]);
      setMetrics(analyticsRes.metrics || {});
      setPharmacyPerformance(analyticsRes.pharmacy_performance || []);
      if (analyticsRes.metrics?.delivery_payout_rate !== undefined) {
        setPayoutRateInput(String(analyticsRes.metrics.delivery_payout_rate));
      }
      setPharmacies(pharmRes.pharmacies || []);
      setDeliveryPartners(delivRes.delivery_partners || []);
      setOrders(ordersRes.orders || []);
      setAuditLogs(auditRes.audit_logs || []);
      if (finRes) {
        setFinancials(finRes);
        if (finRes.settings) {
          setCommRateInput(String(finRes.settings.commission_rate_pct));
          setDelivPayoutInput(String(finRes.settings.delivery_payout_per_order));
        }
      }
      setErrorMsg(null);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "Failed to load Admin analytics.");
    } finally {
      setIsRefreshing(false);
    }
  }, [isAdmin, timeframe]);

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
      await fetchAllAdminData(false);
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
      await fetchAllAdminData(false);
    } catch (err: unknown) {
      setPayoutFeedback(err instanceof Error ? err.message : "Failed to save financial settings.");
    }
  };

  useEffect(() => {
    if (isAdmin) {
      void fetchAllAdminData(false);
    }
  }, [isAdmin, fetchAllAdminData]);

  const handleRealtimeEvent = useCallback((ev: RealtimeEvent) => {
    setNoticeMsg(`Live Update: ${ev.event_type}${ev.order_id ? ` (#${ev.order_id})` : ""}`);
  }, []);

  const { connectionState } = useRealtimeSync({
    enabled: isAdmin,
    onEvent: handleRealtimeEvent,
    onSync: () => {
      void fetchAllAdminData(false);
    },
  });

  const handleAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setIsLoggingIn(true);
    try {
      await login(loginUsername.trim(), loginPassword);
      const st = useAuthStore.getState();
      if (!st.user || st.user.role !== "admin") {
        setLoginError(st.error || "Invalid administrator credentials.");
      }
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleCreatePharmacy = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    try {
      const res = await api.admin.createPharmacy(newPharm);
      setNoticeMsg(res.message || "Pharmacy registered successfully.");
      setShowAddPharmacy(false);
      setNewPharm({
        name: "",
        address: "",
        city: "Bengaluru",
        pincode: "560001",
        phone: "",
        email: "",
        license_number: "",
        password: "",
      });
      await fetchAllAdminData(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to register pharmacy.");
    }
  };

  const handleTogglePharmacyStatus = async (pharmacyId: number, currentStatus: string) => {
    const nextStatus = currentStatus === "approved" ? "suspended" : "approved";
    try {
      await api.admin.updatePharmacyStatus(pharmacyId, nextStatus);
      setNoticeMsg(`Pharmacy #${pharmacyId} updated to ${nextStatus}.`);
      await fetchAllAdminData(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to update pharmacy status.");
    }
  };

  const handleResetPharmacyPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    try {
      await api.admin.resetPharmacyPassword(resetTarget.id, resetPasswordVal);
      setNoticeMsg(`Password updated for ${resetTarget.name}.`);
      setResetTarget(null);
      setResetPasswordVal("");
      await fetchAllAdminData(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to reset pharmacy password.");
    }
  };

  const handleToggleDeliveryStatus = async (userId: number, currentStatus: string) => {
    const nextStatus = currentStatus === "approved" ? "suspended" : "approved";
    try {
      await api.admin.updateDeliveryPartnerStatus(userId, nextStatus);
      setNoticeMsg(`Delivery partner #${userId} status updated to ${nextStatus}.`);
      await fetchAllAdminData(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to update delivery partner.");
    }
  };

  const handleCreateDeliveryPartner = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.admin.createDeliveryPartner(newDelivery);
      setNoticeMsg(`Delivery partner ${newDelivery.full_name} registered (${newDelivery.status}).`);
      setShowAddDelivery(false);
      setNewDelivery({
        full_name: "",
        email: "",
        phone: "",
        vehicle_type: "Two-Wheeler",
        vehicle_number: "",
        driving_license: "",
        password: "",
        status: "approved",
      });
      await fetchAllAdminData(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to register delivery partner.");
    }
  };

  const handleResetDeliveryPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetDeliveryTarget) return;
    try {
      await api.admin.resetDeliveryPartnerPassword(resetDeliveryTarget.id, resetDeliveryPasswordVal);
      setNoticeMsg(`Password updated for ${resetDeliveryTarget.name}.`);
      setResetDeliveryTarget(null);
      setResetDeliveryPasswordVal("");
      await fetchAllAdminData(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to reset delivery partner password.");
    }
  };

  const handleSavePayoutRate = async () => {
    const parsed = Number(payoutRateInput);
    if (Number.isNaN(parsed) || parsed < 0) {
      setErrorMsg("Enter a valid non-negative payout rate.");
      return;
    }
    try {
      await api.admin.updatePayoutRate(parsed);
      setNoticeMsg(`Delivery payout rate updated to ₹${parsed.toFixed(2)} per completed order.`);
      await fetchAllAdminData(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to update payout rate.");
    }
  };

  const handleOrderIntervene = async (orderId: string) => {
    try {
      const res = await api.admin.interveneOrder(orderId, interveneTarget, interveneReason || "Admin operational intervention");
      setNoticeMsg(res.message);
      setSelectedOrder(res.order);
      setInterveneReason("");
      await fetchAllAdminData(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Order intervention rejected by state machine.");
    }
  };

  // Unauthenticated Single-Admin Login Screen (NO Google login, NO public Admin registration)
  if (!isAdmin) {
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
            <Shield className="h-4 w-4 text-sky-400" />
            <span>MediApp Hospital Administrator</span>
          </div>
          <div className="w-20" />
        </header>

        <main className="flex-1 flex items-center justify-center p-6">
          <form onSubmit={handleAdminLogin} className="max-w-md w-full bg-[#0c1220] border border-slate-800 rounded-2xl p-7 space-y-4 shadow-2xl">
            <div className="w-12 h-12 rounded-2xl bg-sky-500/10 border border-sky-500/20 flex items-center justify-center mx-auto text-sky-400">
              <Lock className="h-6 w-6" />
            </div>
            <div className="text-center">
              <h1 className="text-xl font-bold text-white">Administrator Sign-In</h1>
              <p className="text-xs text-slate-400 mt-1">
                Protected single-administrator access. Google login and public registration are disabled.
              </p>
            </div>

            {loginError && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs">
                {loginError}
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1">Administrator Username or Email</label>
              <input
                type="text"
                required
                value={loginUsername}
                onChange={(e) => setLoginUsername(e.target.value)}
                placeholder="admin or admin@mediapp.local"
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white focus:outline-none focus:border-sky-500"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1">Password</label>
              <input
                type="password"
                required
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                placeholder="Enter administrator password"
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white focus:outline-none focus:border-sky-500"
              />
            </div>
            <button
              type="submit"
              disabled={isLoggingIn}
              className="w-full py-2.5 px-4 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-semibold text-sm cursor-pointer disabled:opacity-50"
            >
              {isLoggingIn ? "Signing In..." : "Sign In as Administrator"}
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
              <div className="w-8 h-8 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400">
                <Shield className="h-4 w-4" />
              </div>
              <div>
                <h1 className="text-sm font-bold text-white leading-tight">MediApp Command Center</h1>
                <p className="text-[11px] text-slate-400">
                  {user.email} • Live Sync:{" "}
                  <span className={connectionState === "connected" ? "text-emerald-400" : "text-amber-400"}>
                    {connectionState}
                  </span>
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <select
              value={timeframe}
              onChange={(e) => setTimeframe(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs text-slate-200"
            >
              <option value="all">All Time</option>
              <option value="24h">Last 24 Hours</option>
              <option value="7d">Last 7 Days</option>
              <option value="30d">Last 30 Days</option>
            </select>
            <button
              onClick={() => void fetchAllAdminData(true)}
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

        {/* Navigation Tabs */}
        <div className="flex flex-wrap gap-2 border-b border-slate-800 pb-3">
          {(
            [
              { id: "analytics", label: "Analytics Dashboard" },
              { id: "orders", label: `Order Management (${orders.length})` },
              { id: "pharmacies", label: `Pharmacies (${pharmacies.length})` },
              { id: "delivery", label: `Delivery Partners (${deliveryPartners.length})` },
              { id: "audit", label: `Audit Logs (${auditLogs.length})` },
            ] as Array<{ id: AdminTab; label: string }>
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

        {/* 1. ANALYTICS DASHBOARD */}
        {activeTab === "analytics" && (
          <div className="space-y-6">
            {/* Order Statistics */}
            <section className="space-y-3">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-400 flex items-center gap-2">
                <ShoppingCart className="h-4 w-4 text-sky-400" /> Order Statistics
              </h2>
              <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
                {[
                  { label: "Total Orders", val: metrics.total_orders ?? 0, cls: "text-white" },
                  { label: "New Orders", val: metrics.new_orders ?? 0, cls: "text-sky-400" },
                  { label: "Current / Active", val: metrics.current_orders ?? 0, cls: "text-cyan-400" },
                  { label: "Completed", val: metrics.completed_orders ?? 0, cls: "text-emerald-400" },
                  { label: "Cancelled", val: metrics.cancelled_orders ?? 0, cls: "text-amber-400" },
                  { label: "Rejected / Failed", val: metrics.rejected_orders ?? 0, cls: "text-rose-400" },
                ].map((c) => (
                  <div key={c.label} className="bg-[#0c1220] border border-slate-800 rounded-xl p-4">
                    <span className="text-[11px] text-slate-400 font-semibold">{c.label}</span>
                    <p className={`text-2xl font-bold mt-1 ${c.cls}`}>{Number(c.val)}</p>
                  </div>
                ))}
              </div>
            </section>

            {/* Revenue Statistics (Accurate Financial Distinction) */}
            <section className="space-y-3">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                Revenue & Financial Breakdown
              </h2>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {[
                  { label: "Gross Order Value", val: metrics.gross_order_value ?? 0 },
                  { label: "Revenue Today", val: metrics.revenue_today ?? 0 },
                  { label: "Revenue This Week", val: metrics.revenue_week ?? 0 },
                  { label: "Revenue This Month", val: metrics.revenue_month ?? 0 },
                  { label: "Net Pharmacy Sales", val: metrics.pharmacy_sales ?? 0 },
                  { label: "Platform Fees / Revenue", val: metrics.platform_revenue ?? 0 },
                  { label: "Delivery Payouts", val: metrics.delivery_payouts ?? 0 },
                  { label: "Refunds", val: metrics.refunds ?? 0 },
                ].map((c) => (
                  <div key={c.label} className="bg-[#0c1220] border border-slate-800 rounded-xl p-4">
                    <span className="text-[11px] text-slate-400 font-semibold">{c.label}</span>
                    <p className="text-xl font-bold text-white mt-1">₹{Number(c.val).toFixed(2)}</p>
                  </div>
                ))}
              </div>
            </section>

            {/* Customer, Pharmacy, Delivery Stats */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="bg-[#0c1220] border border-slate-800 rounded-2xl p-5 space-y-2.5">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 flex items-center gap-2">
                  <Users className="h-4 w-4 text-sky-400" /> Customer Statistics
                </h3>
                <div className="flex justify-between text-xs">
                  <span className="text-slate-400">Total Registered</span>
                  <span className="font-bold text-white">{Number(metrics.total_customers ?? 0)}</span>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="text-slate-400">Active Customers</span>
                  <span className="font-bold text-emerald-400">{Number(metrics.active_customers ?? 0)}</span>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="text-slate-400">New Registrations (7d)</span>
                  <span className="font-bold text-cyan-400">{Number(metrics.new_registrations ?? 0)}</span>
                </div>
              </div>

              <div className="bg-[#0c1220] border border-slate-800 rounded-2xl p-5 space-y-2.5">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 flex items-center gap-2">
                  <Store className="h-4 w-4 text-emerald-400" /> Pharmacy Statistics
                </h3>
                <div className="flex justify-between text-xs">
                  <span className="text-slate-400">Total Pharmacies</span>
                  <span className="font-bold text-white">{Number(metrics.total_pharmacies ?? 0)}</span>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="text-slate-400">Active Pharmacies</span>
                  <span className="font-bold text-emerald-400">{Number(metrics.active_pharmacies ?? 0)}</span>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="text-slate-400">Low Stock Alerts</span>
                  <span className="font-bold text-amber-400">{Number(metrics.low_stock_alerts ?? 0)}</span>
                </div>
              </div>

              <div className="bg-[#0c1220] border border-slate-800 rounded-2xl p-5 space-y-2.5">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 flex items-center gap-2">
                  <Bike className="h-4 w-4 text-cyan-400" /> Delivery Statistics
                </h3>
                <div className="flex justify-between text-xs">
                  <span className="text-slate-400">Registered / Active Partners</span>
                  <span className="font-bold text-white">
                    {Number(metrics.registered_delivery_partners ?? 0)} / {Number(metrics.active_delivery_partners ?? 0)}
                  </span>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="text-slate-400">Successful Deliveries</span>
                  <span className="font-bold text-emerald-400">{Number(metrics.successful_deliveries ?? 0)}</span>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="text-slate-400">Pending Payouts</span>
                  <span className="font-bold text-amber-400">₹{Number(metrics.pending_payouts ?? 0).toFixed(2)}</span>
                </div>
              </div>
            </div>

            {/* Pharmacy-wise Performance */}
            <div className="bg-[#0c1220] border border-slate-800 rounded-2xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-800 text-xs font-bold text-white uppercase tracking-wider">
                Pharmacy-Wise Orders & Sales
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-900/80 text-slate-400 uppercase text-[11px]">
                    <tr>
                      <th className="px-4 py-3">Pharmacy</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Orders</th>
                      <th className="px-4 py-3">Gross Sales</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {pharmacyPerformance.map((p) => (
                      <tr key={p.id}>
                        <td className="px-4 py-3 font-semibold text-white">{p.name}</td>
                        <td className="px-4 py-3 text-slate-300">{p.status}</td>
                        <td className="px-4 py-3 font-mono text-cyan-400">{p.orders_count}</td>
                        <td className="px-4 py-3 font-semibold text-emerald-400">₹{Number(p.sales_amount).toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* 2. ORDER MANAGEMENT */}
        {activeTab === "orders" && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            <div className="lg:col-span-2 bg-[#0c1220] border border-slate-800 rounded-2xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-900/80 text-slate-400 uppercase text-[11px]">
                    <tr>
                      <th className="px-4 py-3">Order ID</th>
                      <th className="px-4 py-3">Customer</th>
                      <th className="px-4 py-3">Pharmacy</th>
                      <th className="px-4 py-3">Total</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Inspect</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {orders.map((o) => (
                      <tr key={String(o.id)} className="hover:bg-slate-900/40">
                        <td className="px-4 py-3 font-mono font-semibold text-cyan-400">{String(o.id)}</td>
                        <td className="px-4 py-3 text-slate-200">{String(o.customer_name)}</td>
                        <td className="px-4 py-3 text-slate-400">{String(o.pharmacy_name)}</td>
                        <td className="px-4 py-3 font-semibold text-white">₹{Number(o.total_amount || 0).toFixed(2)}</td>
                        <td className="px-4 py-3">
                          <span className="px-2 py-0.5 rounded bg-sky-500/10 text-sky-300 border border-sky-500/20 font-semibold">
                            {String(o.order_status)}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <button
                            onClick={() => setSelectedOrder(o)}
                            className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-xs text-white cursor-pointer"
                          >
                            View
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="bg-[#0c1220] border border-slate-800 rounded-2xl p-5 space-y-4">
              {!selectedOrder ? (
                <p className="text-xs text-slate-400">Select an order to inspect items, status history, and controlled Admin interventions.</p>
              ) : (
                <>
                  <div className="flex items-start justify-between">
                    <div>
                      <span className="text-xs font-mono font-bold text-cyan-400">{String(selectedOrder.id)}</span>
                      <p className="text-xs text-slate-400 mt-0.5">Payment: {String(selectedOrder.payment_status)}</p>
                    </div>
                    <button onClick={() => setSelectedOrder(null)} className="text-slate-400 hover:text-white cursor-pointer">
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  <div className="text-xs space-y-1 text-slate-300">
                    <p><strong>Customer:</strong> {String(selectedOrder.customer_name)}</p>
                    <p><strong>Pharmacy:</strong> {String(selectedOrder.pharmacy_name)}</p>
                    <p><strong>Delivery Partner:</strong> {String(selectedOrder.delivery_person_name || "Unassigned")}</p>
                    <p><strong>Total:</strong> ₹{Number(selectedOrder.total_amount || 0).toFixed(2)}</p>
                  </div>

                  <div className="border-t border-slate-800 pt-3">
                    <p className="text-[11px] font-bold uppercase text-slate-400 mb-2">Items</p>
                    <ul className="space-y-1 text-xs text-slate-300">
                      {((selectedOrder.items as Array<Record<string, unknown>>) || []).map((it, idx) => (
                        <li key={idx} className="flex justify-between">
                          <span>{String(it.medicine_name_snapshot)} x{String(it.quantity)}</span>
                          <span>₹{Number(it.total_price || 0).toFixed(2)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="border-t border-slate-800 pt-3">
                    <p className="text-[11px] font-bold uppercase text-slate-400 mb-2">Status History</p>
                    <ul className="space-y-1.5 text-[11px] text-slate-300 max-h-40 overflow-y-auto">
                      {((selectedOrder.status_history as Array<Record<string, unknown>>) || []).map((h, idx) => (
                        <li key={idx} className="p-2 rounded bg-slate-900/70 border border-slate-800">
                          <span className="font-semibold text-cyan-300">{String(h.to_status)}</span> ({String(h.role)}) — {String(h.notes || "")}
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="border-t border-slate-800 pt-3 space-y-2">
                    <p className="text-[11px] font-bold uppercase text-slate-400">Controlled Intervention</p>
                    <select
                      value={interveneTarget}
                      onChange={(e) => setInterveneTarget(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                    >
                      <option value="ACCEPTED">ACCEPTED</option>
                      <option value="PREPARING">PREPARING</option>
                      <option value="READY_FOR_PICKUP">READY_FOR_PICKUP</option>
                      <option value="CANCELLED">CANCELLED</option>
                    </select>
                    <input
                      type="text"
                      value={interveneReason}
                      onChange={(e) => setInterveneReason(e.target.value)}
                      placeholder="Audit reason for intervention"
                      className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                    />
                    <button
                      onClick={() => void handleOrderIntervene(String(selectedOrder.id))}
                      className="w-full py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold cursor-pointer"
                    >
                      Apply Transition & Log Audit
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* 3. PHARMACIES MANAGEMENT */}
        {activeTab === "pharmacies" && (
          <div className="space-y-4">
            <div className="flex justify-between items-center">
              <h2 className="text-sm font-bold text-white">Registered Pharmacies</h2>
              <button
                onClick={() => setShowAddPharmacy(!showAddPharmacy)}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                Register New Pharmacy
              </button>
            </div>

            {showAddPharmacy && (
              <form onSubmit={handleCreatePharmacy} className="bg-[#0c1220] border border-sky-500/30 rounded-2xl p-5 grid grid-cols-1 md:grid-cols-2 gap-3.5">
                <input
                  required
                  placeholder="Pharmacy Name"
                  value={newPharm.name}
                  onChange={(e) => setNewPharm({ ...newPharm, name: e.target.value })}
                  className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                />
                <input
                  required
                  type="email"
                  placeholder="Login Email (e.g. store@mediapp.local)"
                  value={newPharm.email}
                  onChange={(e) => setNewPharm({ ...newPharm, email: e.target.value })}
                  className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                />
                <input
                  required
                  placeholder="Address"
                  value={newPharm.address}
                  onChange={(e) => setNewPharm({ ...newPharm, address: e.target.value })}
                  className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                />
                <input
                  required
                  placeholder="Phone"
                  value={newPharm.phone}
                  onChange={(e) => setNewPharm({ ...newPharm, phone: e.target.value })}
                  className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                />
                <input
                  placeholder="License Number (optional)"
                  value={newPharm.license_number}
                  onChange={(e) => setNewPharm({ ...newPharm, license_number: e.target.value })}
                  className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                />
                <input
                  required
                  type="password"
                  minLength={6}
                  placeholder="Initial Password (min 6 chars)"
                  value={newPharm.password}
                  onChange={(e) => setNewPharm({ ...newPharm, password: e.target.value })}
                  className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                />
                <div className="md:col-span-2 flex justify-end gap-2">
                  <button type="button" onClick={() => setShowAddPharmacy(false)} className="px-4 py-2 rounded-xl bg-slate-800 text-xs text-slate-300 cursor-pointer">
                    Cancel
                  </button>
                  <button type="submit" className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white cursor-pointer">
                    Create Pharmacy Account
                  </button>
                </div>
              </form>
            )}

            <div className="bg-[#0c1220] border border-slate-800 rounded-2xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-900/80 text-slate-400 uppercase text-[11px]">
                    <tr>
                      <th className="px-4 py-3">Pharmacy</th>
                      <th className="px-4 py-3">Login Email</th>
                      <th className="px-4 py-3">Address</th>
                      <th className="px-4 py-3">Orders</th>
                      <th className="px-4 py-3">Sales</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {pharmacies.map((p) => (
                      <tr key={String(p.id)}>
                        <td className="px-4 py-3 font-semibold text-white">{String(p.name)}</td>
                        <td className="px-4 py-3 text-slate-300">{String(p.login_email || p.email)}</td>
                        <td className="px-4 py-3 text-slate-400">{String(p.address)}</td>
                        <td className="px-4 py-3 font-mono text-cyan-400">{String(p.orders_count ?? 0)}</td>
                        <td className="px-4 py-3 font-semibold text-emerald-400">₹{Number(p.total_sales || 0).toFixed(2)}</td>
                        <td className="px-4 py-3">
                          <span className={`px-2 py-0.5 rounded font-semibold ${p.status === "approved" ? "bg-emerald-500/10 text-emerald-400" : "bg-rose-500/10 text-rose-400"}`}>
                            {String(p.status)}
                          </span>
                        </td>
                        <td className="px-4 py-3 flex gap-2">
                          <button
                            onClick={() => void handleTogglePharmacyStatus(Number(p.id), String(p.status))}
                            className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-xs text-white cursor-pointer"
                          >
                            {p.status === "approved" ? "Deactivate" : "Activate"}
                          </button>
                          <button
                            onClick={() => setResetTarget({ id: Number(p.id), name: String(p.name) })}
                            className="px-2.5 py-1 rounded bg-sky-500/15 border border-sky-500/30 text-sky-300 text-xs flex items-center gap-1 cursor-pointer"
                          >
                            <KeyRound className="h-3 w-3" /> Reset PW
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {resetTarget && (
              <form onSubmit={handleResetPharmacyPassword} className="bg-[#0c1220] border border-amber-500/30 rounded-2xl p-4 flex flex-wrap items-center gap-3">
                <span className="text-xs font-semibold text-white">Reset password for {resetTarget.name}:</span>
                <input
                  required
                  type="password"
                  minLength={6}
                  value={resetPasswordVal}
                  onChange={(e) => setResetPasswordVal(e.target.value)}
                  placeholder="New password (min 6 chars)"
                  className="px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                />
                <button type="submit" className="px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-bold cursor-pointer">
                  Save Password
                </button>
                <button type="button" onClick={() => setResetTarget(null)} className="px-3 py-1.5 rounded-lg bg-slate-800 text-slate-300 text-xs cursor-pointer">
                  Cancel
                </button>
              </form>
            )}
          </div>
        )}

        {/* 4. DELIVERY PARTNERS & PAYOUT RATE */}
        {activeTab === "delivery" && (
          <div className="space-y-4">
            <div className="bg-[#0c1220] border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-xs font-bold text-white uppercase">Configurable Delivery Payout Rate</h3>
                <p className="text-[11px] text-slate-400">Applied authoritatively upon each completed delivery.</p>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs text-slate-400">₹</span>
                <input
                  type="number"
                  min={0}
                  step="1"
                  value={payoutRateInput}
                  onChange={(e) => setPayoutRateInput(e.target.value)}
                  className="w-24 px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                />
                <button onClick={() => void handleSavePayoutRate()} className="px-3.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold cursor-pointer">
                  Update Rate
                </button>
              </div>
            </div>

            <div className="flex justify-between items-center">
              <h2 className="text-sm font-bold text-white">Delivery Partners &amp; Credentials</h2>
              <button
                id="btn-show-add-delivery"
                onClick={() => setShowAddDelivery(!showAddDelivery)}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                Register Delivery Partner
              </button>
            </div>

            {showAddDelivery && (
              <form
                onSubmit={handleCreateDeliveryPartner}
                className="bg-[#0c1220] border border-sky-500/30 rounded-2xl p-5 grid grid-cols-1 md:grid-cols-2 gap-3.5"
              >
                <input
                  required
                  placeholder="Full Name"
                  value={newDelivery.full_name}
                  onChange={(e) => setNewDelivery({ ...newDelivery, full_name: e.target.value })}
                  className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                />
                <input
                  required
                  type="email"
                  placeholder="Login Email / Username (e.g. rider1@mediapp.local)"
                  value={newDelivery.email}
                  onChange={(e) => setNewDelivery({ ...newDelivery, email: e.target.value })}
                  className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                />
                <input
                  required
                  placeholder="Phone Number"
                  value={newDelivery.phone}
                  onChange={(e) => setNewDelivery({ ...newDelivery, phone: e.target.value })}
                  className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                />
                <select
                  value={newDelivery.vehicle_type}
                  onChange={(e) => setNewDelivery({ ...newDelivery, vehicle_type: e.target.value })}
                  className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                >
                  <option value="Two-Wheeler">Two-Wheeler</option>
                  <option value="EV Scooter">EV Scooter</option>
                  <option value="Bicycle">Bicycle</option>
                  <option value="Van">Van</option>
                </select>
                <input
                  required
                  placeholder="Vehicle Number (e.g. KA-01-AB-1234)"
                  value={newDelivery.vehicle_number}
                  onChange={(e) => setNewDelivery({ ...newDelivery, vehicle_number: e.target.value })}
                  className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                />
                <input
                  required
                  placeholder="Driving License Number"
                  value={newDelivery.driving_license}
                  onChange={(e) => setNewDelivery({ ...newDelivery, driving_license: e.target.value })}
                  className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                />
                <input
                  required
                  type="password"
                  minLength={6}
                  placeholder="Initial Password (min 6 chars)"
                  value={newDelivery.password}
                  onChange={(e) => setNewDelivery({ ...newDelivery, password: e.target.value })}
                  className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                />
                <select
                  value={newDelivery.status}
                  onChange={(e) => setNewDelivery({ ...newDelivery, status: e.target.value as "approved" | "pending" })}
                  className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                >
                  <option value="approved">Approved (Immediate Login)</option>
                  <option value="pending">Pending Approval</option>
                </select>
                <div className="md:col-span-2 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAddDelivery(false)}
                    className="px-4 py-2 rounded-xl bg-slate-800 text-xs text-slate-300 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white cursor-pointer"
                  >
                    Create Delivery Partner
                  </button>
                </div>
              </form>
            )}

            <div className="bg-[#0c1220] border border-slate-800 rounded-2xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-900/80 text-slate-400 uppercase text-[11px]">
                    <tr>
                      <th className="px-4 py-3">Partner</th>
                      <th className="px-4 py-3">Login Email</th>
                      <th className="px-4 py-3">Vehicle &amp; License</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Deliveries</th>
                      <th className="px-4 py-3">Earnings</th>
                      <th className="px-4 py-3">Pending</th>
                      <th className="px-4 py-3">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {deliveryPartners.map((dp) => (
                      <tr key={String(dp.user_id)}>
                        <td className="px-4 py-3">
                          <p className="font-semibold text-white">{String(dp.full_name)}</p>
                          <p className="text-[11px] text-slate-400">{String(dp.phone || "")}</p>
                        </td>
                        <td className="px-4 py-3 text-slate-300">{String(dp.email)}</td>
                        <td className="px-4 py-3 text-slate-400">
                          <p>{String(dp.vehicle_type || "Two-Wheeler")}{dp.vehicle_number ? ` • ${String(dp.vehicle_number)}` : ""}</p>
                          {dp.driving_license ? <p className="text-[11px] text-slate-500">DL: {String(dp.driving_license)}</p> : null}
                        </td>
                        <td className="px-4 py-3">
                          <span className={`px-2 py-0.5 rounded font-semibold ${dp.status === "approved" ? "bg-emerald-500/10 text-emerald-400" : "bg-amber-500/10 text-amber-300"}`}>
                            {String(dp.status)}
                          </span>
                        </td>
                        <td className="px-4 py-3 font-mono text-cyan-400">{String(dp.successful_deliveries ?? 0)}</td>
                        <td className="px-4 py-3 font-semibold text-emerald-400">₹{Number(dp.total_earnings || 0).toFixed(2)}</td>
                        <td className="px-4 py-3 text-amber-400">₹{Number(dp.pending_payout || 0).toFixed(2)}</td>
                        <td className="px-4 py-3 flex gap-2">
                          <button
                            onClick={() => void handleToggleDeliveryStatus(Number(dp.user_id), String(dp.status))}
                            className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-xs text-white cursor-pointer"
                          >
                            {dp.status === "approved" ? "Suspend" : "Approve"}
                          </button>
                          <button
                            onClick={() => setResetDeliveryTarget({ id: Number(dp.user_id), name: String(dp.full_name) })}
                            className="px-2.5 py-1 rounded bg-sky-500/15 border border-sky-500/30 text-sky-300 text-xs flex items-center gap-1 cursor-pointer"
                          >
                            <KeyRound className="h-3 w-3" /> Reset PW
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {resetDeliveryTarget && (
              <form onSubmit={handleResetDeliveryPassword} className="bg-[#0c1220] border border-amber-500/30 rounded-2xl p-4 flex flex-wrap items-center gap-3">
                <span className="text-xs font-semibold text-white">Reset password for {resetDeliveryTarget.name}:</span>
                <input
                  required
                  type="password"
                  minLength={6}
                  value={resetDeliveryPasswordVal}
                  onChange={(e) => setResetDeliveryPasswordVal(e.target.value)}
                  placeholder="New password (min 6 chars)"
                  className="px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                />
                <button type="submit" className="px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-bold cursor-pointer">
                  Save Password
                </button>
                <button type="button" onClick={() => setResetDeliveryTarget(null)} className="px-3 py-1.5 rounded-lg bg-slate-800 text-slate-300 text-xs cursor-pointer">
                  Cancel
                </button>
              </form>
            )}
          </div>
        )}

        {/* 5. AUDIT LOGS */}
        {activeTab === "audit" && (
          <div className="bg-[#0c1220] border border-slate-800 rounded-2xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center gap-2 text-xs font-bold text-white uppercase">
              <FileText className="h-4 w-4 text-sky-400" /> Administrative Audit Trail
            </div>
            {auditLogs.length === 0 ? (
              <div className="p-8 text-center text-slate-400 text-xs">No administrative audit entries yet.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-900/80 text-slate-400 uppercase text-[11px]">
                    <tr>
                      <th className="px-4 py-3">Timestamp</th>
                      <th className="px-4 py-3">Admin</th>
                      <th className="px-4 py-3">Action</th>
                      <th className="px-4 py-3">Entity</th>
                      <th className="px-4 py-3">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {auditLogs.map((a) => (
                      <tr key={String(a.id)}>
                        <td className="px-4 py-3 text-slate-400">{String(a.created_at)}</td>
                        <td className="px-4 py-3 text-slate-200">{String(a.user_email || "system")}</td>
                        <td className="px-4 py-3 font-mono text-cyan-400">{String(a.action)}</td>
                        <td className="px-4 py-3 text-slate-300">{String(a.entity_type)} #{String(a.entity_id || "")}</td>
                        <td className="px-4 py-3 text-slate-400 font-mono text-[11px]">{String(a.details_json || "{}")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
