"use client";

import React, { useState, useEffect } from "react";
import { X, Trash2, Plus, Minus, ShieldCheck, AlertTriangle, ArrowRight, ShoppingBag, CreditCard, Banknote, Smartphone } from "lucide-react";
import { useCartStore } from "@/store/useCartStore";
import { useAuthStore } from "@/store/useAuthStore";
import { api, Prescription } from "@/lib/api";

interface CartDrawerProps {
  onOrderPlaced?: (orderId: number) => void;
  onOpenUploadRx?: () => void;
  onOpenAuth?: () => void;
}

export function CartDrawer({ onOrderPlaced, onOpenUploadRx, onOpenAuth }: CartDrawerProps) {
  const { cart, isOpen, setIsOpen, updateQuantity, removeItem, clearCart } = useCartStore();
  const { user } = useAuthStore();
  const [address, setAddress] = useState("Flat 402, Green Glen Layout, Bellandur, Bengaluru 560103");
  const [paymentMethod, setPaymentMethod] = useState<"COD" | "UPI" | "CARD">("COD");
  const [userPrescriptions, setUserPrescriptions] = useState<Prescription[]>([]);
  const [selectedRxId, setSelectedRxId] = useState<number | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [orderSuccess, setOrderSuccess] = useState<{ orderNumber: string; txnRef?: string } | null>(null);
  const [confirmedOrder, setConfirmedOrder] = useState<{
    id: string | number;
    items: Array<{ name: string; quantity: number; unit_price: number; line_total: number }>;
    total: number;
    address: string;
    status: string;
  } | null>(null);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [pendingPayment, setPendingPayment] = useState<{
    orderId: string | number;
    orderNumber: string;
    totalAmount: number;
    paymentMethod: "UPI" | "CARD";
  } | null>(() => {
    if (typeof window === "undefined") return null;
    try {
      const raw = localStorage.getItem("mediapp_pending_payment");
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });

  const items = cart?.items || [];
  const pricing = cart?.pricing || { subtotal: 0, delivery_fee: 0, tax: 0, discount: 0, total: 0 };
  const hasRx = cart?.has_prescription_items || false;
  const hasOutOfStock = items.some((it) => (it.stock_quantity ?? 0) < it.quantity || !it.is_available);

  useEffect(() => {
    if (isOpen) {
      api.auth
        .getCurrentUser()
        .then((res) => {
          if (res.user?.address) {
            setAddress(res.user.address);
          }
        })
        .catch(() => {});
    }
  }, [isOpen]);

  useEffect(() => {
    if (isOpen && hasRx) {
      api.prescriptions
        .list()
        .then((res) => {
          const list = res.prescriptions || [];
          setUserPrescriptions(list);
          if (list.length > 0 && !selectedRxId) {
            setSelectedRxId(list[0].id);
          }
        })
        .catch(() => {
          setUserPrescriptions([]);
        });
    }
  }, [isOpen, hasRx, selectedRxId]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsOpen(false);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, setIsOpen]);

  if (!isOpen) return null;

  const isAddressValid = address.trim().length >= 10;

  const handleCheckout = async () => {
    if (!user || (!user.email && !user.user_id)) {
      setCheckoutError("Customer sign-in required: Please sign in or register to place your order.");
      if (onOpenAuth) onOpenAuth();
      setTimeout(() => setCheckoutError(null), 5000);
      return;
    }

    if (user.auth_provider !== "google") {
      setCheckoutError("Google sign-in is required to place an order. Please continue with Google.");
      if (onOpenAuth) onOpenAuth();
      setTimeout(() => setCheckoutError(null), 5000);
      return;
    }

    if (!isAddressValid) {
      setCheckoutError("Please provide a valid delivery address with at least 10 characters.");
      setTimeout(() => setCheckoutError(null), 4000);
      return;
    }

    if (hasRx && !selectedRxId) {
      setCheckoutError("This order contains prescription-only (Rx) medicines. Please upload or link a prescription.");
      setTimeout(() => setCheckoutError(null), 4000);
      return;
    }

    try {
      setIsSubmitting(true);
      const res = await api.orders.create({
        delivery_address: address,
        payment_method: paymentMethod,
        prescription_id: hasRx && selectedRxId ? selectedRxId : undefined,
      });
      const orderNum = String(res.order_number || res.order?.order_number || res.order_id || res.order?.id);
      const orderId = res.order_id || res.order?.id || orderNum;
      const backendTotal = Number(res.total_amount ?? res.order?.total_amount ?? pricing.total);

      if (paymentMethod === "UPI" || paymentMethod === "CARD") {
        await api.payments.createOrder(orderId);
        const pendingObj = {
          orderId,
          orderNumber: orderNum,
          totalAmount: backendTotal,
          paymentMethod,
        };
        setPendingPayment(pendingObj);
        if (typeof window !== "undefined") {
          localStorage.setItem("mediapp_pending_payment", JSON.stringify(pendingObj));
        }
        await clearCart();
        return;
      }

      const snapshotItems = items.map((i) => ({
        name: i.name,
        quantity: i.quantity,
        unit_price: i.unit_price,
        line_total: i.line_total,
      }));
      setConfirmedOrder({
        id: res.order?.id || orderNum,
        items: snapshotItems,
        total: res.total_amount ?? res.order?.total_amount ?? pricing.total,
        address: address.trim(),
        status: res.order?.order_status || res.order?.status || "PLACED",
      });
      setOrderSuccess({ orderNumber: String(res.order?.id || orderNum) });
      await clearCart();
      if (onOrderPlaced) onOrderPlaced(Number(orderId) || 1);
    } catch (err: unknown) {
      setCheckoutError(err instanceof Error ? err.message : "Checkout failed");
      setTimeout(() => setCheckoutError(null), 5000);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSimulatedPayment = async (outcome: "success" | "failed" | "cancelled") => {
    if (!pendingPayment) return;
    setIsSubmitting(true);
    setCheckoutError(null);
    try {
      const verifyRes = await api.payments.verify(pendingPayment.orderId, {
        status: outcome,
        payment_method: `DEMO_${pendingPayment.paymentMethod}`,
        amount: pendingPayment.totalAmount,
      });
      if (typeof window !== "undefined") {
        localStorage.removeItem("mediapp_pending_payment");
      }
      const txnRef = (verifyRes as unknown as { transaction_reference?: string }).transaction_reference;
      const ordNum = pendingPayment.orderNumber;
      const ordId = pendingPayment.orderId;
      setPendingPayment(null);
      setOrderSuccess({ orderNumber: ordNum, txnRef });
      if (onOrderPlaced) onOrderPlaced(Number(ordId) || 1);
      setTimeout(() => {
        setOrderSuccess(null);
        setIsOpen(false);
      }, 3000);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Simulated payment did not complete.";
      setCheckoutError(msg);
      if (outcome === "cancelled") {
        if (typeof window !== "undefined") {
          localStorage.removeItem("mediapp_pending_payment");
        }
        setPendingPayment(null);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 overflow-hidden">
      {/* Backdrop */}
      <div
        onClick={() => setIsOpen(false)}
        className="absolute inset-0 bg-slate-950/60 backdrop-blur-xs transition-opacity"
      />

      <div className="fixed inset-y-0 right-0 max-w-full flex pl-10">
        <div
          id="cart-drawer-panel"
          role="dialog"
          aria-label="Patient shopping cart"
          className="w-screen max-w-md bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col justify-between"
        >
          {/* Header */}
          <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-xl bg-sky-500/10 text-sky-600 dark:text-sky-400">
                <ShoppingBag className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">Prescription Cart</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {cart?.pharmacy_name || "Apollo Clinical Hub"}
                </p>
              </div>
            </div>
            <button
              onClick={() => setIsOpen(false)}
              aria-label="Close cart drawer"
              className="p-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {/* Body Content */}
          <div className="flex-1 overflow-y-auto p-6 space-y-4">
            {pendingPayment ? (
              <div className="p-5 rounded-2xl border border-sky-500/40 bg-sky-500/5 space-y-4 my-4">
                <div className="flex items-center justify-between">
                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                    DEMO PAYMENT MODE — Simulation Only
                  </span>
                  <span className="text-[11px] font-mono text-slate-500">No real charge</span>
                </div>
                <div className="space-y-1">
                  <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                    Complete Simulated Payment
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Backend-verified order total ready for simulated {pendingPayment.paymentMethod} authorization.
                  </p>
                </div>
                <div className="p-3.5 rounded-xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-slate-500">Order ID</span>
                    <span className="font-mono font-bold text-slate-900 dark:text-slate-100">{pendingPayment.orderNumber}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Method</span>
                    <span className="font-semibold text-sky-600 dark:text-sky-400">DEMO {pendingPayment.paymentMethod}</span>
                  </div>
                  <div className="flex justify-between pt-2 border-t border-slate-100 dark:border-slate-800 text-sm font-extrabold">
                    <span className="text-slate-700 dark:text-slate-300">Total Amount</span>
                    <span className="text-emerald-600 dark:text-emerald-400">₹{pendingPayment.totalAmount.toFixed(2)}</span>
                  </div>
                </div>
                {checkoutError && (
                  <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/20 text-xs font-semibold text-rose-700 dark:text-rose-400">
                    {checkoutError}
                  </div>
                )}
                <div className="space-y-2 pt-1">
                  <button
                    id="btn-demo-pay-success"
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => handleSimulatedPayment("success")}
                    className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs cursor-pointer disabled:opacity-50"
                  >
                    {isSubmitting ? "Processing..." : "Simulate Payment Success (DEMO)"}
                  </button>
                  <button
                    id="btn-demo-pay-fail"
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => handleSimulatedPayment("failed")}
                    className="w-full py-2 rounded-xl bg-rose-600/90 hover:bg-rose-600 text-white font-semibold text-xs cursor-pointer disabled:opacity-50"
                  >
                    Simulate Payment Failure (DEMO)
                  </button>
                  <button
                    id="btn-demo-pay-cancel"
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => handleSimulatedPayment("cancelled")}
                    className="w-full py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold text-xs cursor-pointer disabled:opacity-50"
                  >
                    Cancel Payment
                  </button>
                </div>
              </div>
            ) : orderSuccess ? (
              <div className="p-6 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 space-y-4 my-4">
                <div className="text-center space-y-2">
                  <ShieldCheck className="h-12 w-12 text-emerald-500 mx-auto" />
                  <h3 className="text-lg font-bold text-emerald-800 dark:text-emerald-300">
                    Order Confirmed!
                  </h3>
                  <p className="text-xs text-emerald-700 dark:text-emerald-400">
                    Order ID: <strong className="font-mono">{orderSuccess.orderNumber}</strong>
                    {orderSuccess.txnRef ? <> · Txn: <span className="font-mono">{orderSuccess.txnRef}</span></> : null} • Status:{" "}
                    <strong>{confirmedOrder?.status || "PLACED"}</strong>
                  </p>
                </div>

                {confirmedOrder && (
                  <div className="text-left text-xs space-y-2 border-t border-emerald-500/20 pt-3">
                    <p className="text-slate-600 dark:text-slate-300">
                      <strong>Delivery Address:</strong> {confirmedOrder.address}
                    </p>
                    <ul className="space-y-1 text-slate-600 dark:text-slate-300">
                      {confirmedOrder.items.map((it, idx) => (
                        <li key={idx} className="flex justify-between">
                          <span>{it.name} x{it.quantity} (@ ₹{it.unit_price})</span>
                          <span className="font-semibold">₹{it.line_total.toFixed(2)}</span>
                        </li>
                      ))}
                    </ul>
                    <div className="flex justify-between font-bold text-slate-900 dark:text-white pt-2 border-t border-emerald-500/20">
                      <span>Total Amount</span>
                      <span>₹{Number(confirmedOrder.total).toFixed(2)}</span>
                    </div>
                  </div>
                )}

                <div className="pt-2 text-center">
                  <button
                    id="btn-view-tracking-now"
                    type="button"
                    onClick={() => {
                      setOrderSuccess(null);
                      setConfirmedOrder(null);
                      setIsOpen(false);
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-xs transition-all cursor-pointer"
                  >
                    <span>View Order Tracking Now</span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ) : items.length === 0 ? (
              <div className="text-center py-16 space-y-3">
                <ShoppingBag className="h-12 w-12 text-slate-300 dark:text-slate-700 mx-auto" />
                <p className="text-sm font-medium text-slate-500 dark:text-slate-400">
                  Your prescription cart is currently empty.
                </p>
              </div>
            ) : (
              <>
                {/* Rx Warning Notice & Prescription Selection */}
                {hasRx && (
                  <div className="space-y-3 p-3.5 rounded-xl border border-amber-500/30 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-300">
                    <div className="flex items-start gap-2.5">
                      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
                      <div>
                        <strong className="block font-semibold">Prescription (Rx) Required</strong>
                        Contains prescription medicines. A valid doctor&apos;s prescription must be attached for pharmacist verification.
                      </div>
                    </div>

                    {userPrescriptions.length > 0 ? (
                      <div className="pt-2 border-t border-amber-500/20">
                        <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                          Select Uploaded Prescription:
                        </label>
                        <select
                          value={selectedRxId ?? ""}
                          onChange={(e) => setSelectedRxId(Number(e.target.value))}
                          className="w-full text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-2 text-slate-800 dark:text-slate-200"
                        >
                          {userPrescriptions.map((rx) => (
                            <option key={rx.id} value={rx.id}>
                              Rx #{rx.id} - {rx.original_filename} ({rx.status.toUpperCase()})
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : (
                      <div className="p-2.5 rounded-lg bg-amber-500/20 text-amber-900 dark:text-amber-200 text-[11px] space-y-2">
                        <p>No uploaded prescription found on this account. A valid doctor&apos;s prescription is required before completing checkout.</p>
                        {onOpenUploadRx && (
                          <button
                            type="button"
                            onClick={() => {
                              setIsOpen(false);
                              onOpenUploadRx();
                            }}
                            className="w-full py-1.5 px-3 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold text-xs shadow-xs transition-all cursor-pointer"
                          >
                            Upload Doctor Prescription Now
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Out of Stock Warning */}
                {hasOutOfStock && (
                  <div className="p-3 rounded-xl border border-rose-500/30 bg-rose-500/10 text-xs text-rose-800 dark:text-rose-300 flex items-start gap-2">
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
                    <div>
                      <strong className="block font-semibold">Insufficient Pharmacy Inventory</strong>
                      Certain items in your cart exceed available stock. Please adjust quantities or remove unavailable formulations before placing your order.
                    </div>
                  </div>
                )}

                {/* Drug-Drug Interaction (DDI) Contraindication Banner */}
                {cart?.drug_interactions?.has_interactions && (
                  <div className="p-3.5 rounded-xl border border-rose-500/30 bg-rose-500/10 text-xs text-rose-800 dark:text-rose-300 space-y-2">
                    <div className="flex items-center gap-2 font-bold text-rose-900 dark:text-rose-200">
                      <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                      <span>Potential Drug Interaction Alert</span>
                    </div>
                    {cart.drug_interactions.interactions.map((interaction, idx) => (
                      <div key={idx} className="p-2.5 rounded-lg bg-white/70 dark:bg-slate-900/70 border border-rose-500/20 text-[11px] space-y-1">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-slate-800 dark:text-slate-200">
                            {interaction.drugs.join(" + ")}
                          </span>
                          <span className="px-1.5 py-0.5 rounded-full text-[9px] font-bold uppercase bg-rose-500/20 text-rose-700 dark:text-rose-400">
                            {interaction.severity}
                          </span>
                        </div>
                        <p className="text-slate-600 dark:text-slate-400">{interaction.description}</p>
                      </div>
                    ))}
                  </div>
                )}

                {/* Items List */}
                <div className="space-y-3">
                  {items.map((item) => (
                    <div
                      key={item.cart_item_id}
                      className="p-3.5 rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40 flex items-start justify-between gap-3"
                    >
                      <div className="flex-1 min-w-0">
                        <div className="font-semibold text-sm text-slate-900 dark:text-slate-100 truncate">
                          {item.name}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                          {item.generic_name} • {item.dosage_form}
                        </div>
                        <div className="text-xs font-bold text-slate-800 dark:text-slate-200 mt-1">
                          ₹{item.unit_price.toFixed(2)} × {item.quantity} = ₹{item.line_total.toFixed(2)}
                        </div>
                      </div>

                      {/* Quantity Controls */}
                      <div className="flex items-center gap-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-1">
                        <button
                          onClick={() => updateQuantity(item.cart_item_id, item.quantity - 1)}
                          aria-label={`Decrease quantity of ${item.name}`}
                          className="p-1 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                        >
                          <Minus className="h-3 w-3" />
                        </button>
                        <span className="w-5 text-center text-xs font-bold">{item.quantity}</span>
                        <button
                          onClick={() => updateQuantity(item.cart_item_id, item.quantity + 1)}
                          aria-label={`Increase quantity of ${item.name}`}
                          className="p-1 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                      </div>

                      <button
                        onClick={() => removeItem(item.cart_item_id)}
                        aria-label={`Remove ${item.name} from cart`}
                        className="p-1 text-slate-400 hover:text-rose-600 transition-colors cursor-pointer"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>

                {/* Delivery Address Input */}
                <div className="space-y-1.5 pt-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Clinical Delivery Address
                    </label>
                    <span className="text-[10px] text-slate-400">Min 10 characters</span>
                  </div>
                  <textarea
                    id="cart-delivery-address"
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    rows={2}
                    className={`w-full text-xs rounded-xl border p-2.5 text-slate-800 dark:text-slate-200 focus:outline-hidden focus:ring-2 focus:ring-sky-500 transition-colors ${
                      address.trim().length > 0 && !isAddressValid
                        ? "border-rose-400 dark:border-rose-800 bg-rose-50/30 dark:bg-rose-950/20"
                        : "border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950"
                    }`}
                  />
                  {!isAddressValid && (
                    <p className="text-[11px] text-rose-600 dark:text-rose-400 font-medium">
                      Please enter a complete clinical delivery address (at least 10 characters).
                    </p>
                  )}
                </div>

                {/* Payment Method Selector */}
                <div className="space-y-1.5 pt-2">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Payment Method
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => setPaymentMethod("COD")}
                      className={`flex flex-col items-center justify-center p-2 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
                        paymentMethod === "COD"
                          ? "border-sky-500 bg-sky-50/70 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 shadow-xs"
                          : "border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:border-slate-300"
                      }`}
                    >
                      <Banknote className="h-4 w-4 mb-1 text-sky-600 dark:text-sky-400" />
                      <span>COD (DEMO)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPaymentMethod("UPI")}
                      className={`flex flex-col items-center justify-center p-2 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
                        paymentMethod === "UPI"
                          ? "border-sky-500 bg-sky-50/70 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 shadow-xs"
                          : "border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:border-slate-300"
                      }`}
                    >
                      <Smartphone className="h-4 w-4 mb-1 text-sky-600 dark:text-sky-400" />
                      <span>UPI (DEMO)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPaymentMethod("CARD")}
                      className={`flex flex-col items-center justify-center p-2 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
                        paymentMethod === "CARD"
                          ? "border-sky-500 bg-sky-50/70 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 shadow-xs"
                          : "border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:border-slate-300"
                      }`}
                    >
                      <CreditCard className="h-4 w-4 mb-1 text-sky-600 dark:text-sky-400" />
                      <span>Card (DEMO)</span>
                    </button>
                  </div>

                  {/* Payment Verification Information Preview */}
                  {paymentMethod === "UPI" && (
                    <div className="p-2.5 rounded-xl bg-sky-50 dark:bg-sky-950/30 border border-sky-100 dark:border-sky-900/40 text-[11px] text-sky-800 dark:text-sky-300 space-y-0.5">
                      <div className="font-semibold">UPI Express Checkout</div>
                      <p className="text-slate-500 dark:text-slate-400">Direct instant transfer via Google Pay, PhonePe, or Paytm UPI VPA.</p>
                    </div>
                  )}

                  {paymentMethod === "CARD" && (
                    <div className="p-2.5 rounded-xl bg-sky-50 dark:bg-sky-950/30 border border-sky-100 dark:border-sky-900/40 text-[11px] text-sky-800 dark:text-sky-300 space-y-0.5">
                      <div className="font-semibold">Secure Card Checkout</div>
                      <p className="text-slate-500 dark:text-slate-400">PCI-DSS Level 1 compliant clinical billing (Debit / Credit card).</p>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>

          {/* Footer & Totals */}
          {items.length > 0 && !orderSuccess && !pendingPayment && (
            <div className="p-6 border-t border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/60 space-y-3">
              <div className="space-y-1.5 text-xs text-slate-600 dark:text-slate-400">
                <div className="flex justify-between">
                  <span>Subtotal ({items.length} items)</span>
                  <span className="font-semibold text-slate-800 dark:text-slate-200">
                    ₹{pricing.subtotal.toFixed(2)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Cold-Chain Express Delivery</span>
                  <span className="font-semibold text-slate-800 dark:text-slate-200">
                    {pricing.delivery_fee === 0 ? "FREE" : `₹${pricing.delivery_fee.toFixed(2)}`}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Estimated Taxes (GST 5%)</span>
                  <span className="font-semibold text-slate-800 dark:text-slate-200">
                    ₹{pricing.tax.toFixed(2)}
                  </span>
                </div>
                <div className="flex justify-between text-sm font-extrabold text-slate-900 dark:text-slate-100 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <span>Total Amount</span>
                  <span>₹{pricing.total.toFixed(2)}</span>
                </div>
              </div>

              {checkoutError && (
                <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/20 text-xs font-semibold text-rose-700 dark:text-rose-400">
                  {checkoutError}
                </div>
              )}

              <button
                id="btn-cart-checkout"
                type="button"
                onClick={handleCheckout}
                disabled={isSubmitting || hasOutOfStock || (hasRx && !selectedRxId) || !isAddressValid}
                className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-sky-600 hover:bg-sky-700 active:scale-95 text-white font-semibold text-sm shadow-md transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <span>
                  {isSubmitting
                    ? "Placing Clinical Order..."
                    : hasOutOfStock
                    ? "Adjust Stock to Place Order"
                    : !isAddressValid
                    ? "Valid Address Required"
                    : hasRx && !selectedRxId
                    ? "Prescription Required"
                    : "Confirm & Place Order"}
                </span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
