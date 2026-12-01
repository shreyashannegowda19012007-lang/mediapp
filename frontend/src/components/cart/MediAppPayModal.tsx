"use client";

import React, { useState } from "react";
import {
  ShieldCheck,
  Smartphone,
  CreditCard,
  Building2,
  Lock,
  CheckCircle2,
  XCircle,
  Loader2,
  AlertTriangle,
  ArrowLeft,
  RefreshCw,
} from "lucide-react";
import { api } from "@/lib/api";

export type MediAppPayMethod = "UPI" | "CARD" | "NET_BANKING";

export interface PendingGatewayOrder {
  orderId: string | number;
  orderNumber: string;
  totalAmount: number;
  paymentMethod: MediAppPayMethod;
  providerOrderId?: string;
}

interface MediAppPayModalProps {
  pendingOrder: PendingGatewayOrder;
  onSuccess: (details: { orderId: string | number; orderNumber: string; txnRef: string; method: string; amount: number; timestamp: string }) => void;
  onReturnToCheckout: () => void;
  onViewOrders?: () => void;
}

const PROCESSING_STEPS = [
  "Connecting securely to MediApp Pay...",
  "Processing simulated payment request...",
  "Verifying transaction with backend...",
  "Confirming order & updating ledger...",
];

const INDIAN_BANKS = [
  { code: "HDFC", name: "HDFC Bank" },
  { code: "ICICI", name: "ICICI Bank" },
  { code: "SBI", name: "State Bank of India" },
  { code: "AXIS", name: "Axis Bank" },
  { code: "KOTAK", name: "Kotak Mahindra Bank" },
  { code: "TEST_FAIL", name: "Simulated Decline Bank (Test Fail)" },
];

export function MediAppPayModal({
  pendingOrder,
  onSuccess,
  onReturnToCheckout,
  onViewOrders,
}: MediAppPayModalProps) {
  const [method, setMethod] = useState<MediAppPayMethod>(pendingOrder.paymentMethod || "UPI");
  const [stage, setStage] = useState<"select" | "bank_auth" | "processing" | "success" | "failed">("select");
  const [processingStepIdx, setProcessingStepIdx] = useState(0);

  // UPI state
  const [upiApp, setUpiApp] = useState<"Google Pay" | "PhonePe" | "Paytm" | "BHIM">("Google Pay");
  const [upiId, setUpiId] = useState("customer@okicici");

  // Card state (never persisted or transmitted in full)
  const [cardBrand, setCardBrand] = useState<"Visa" | "Mastercard" | "RuPay">("Visa");
  const [cardHolder, setCardHolder] = useState("Test Customer");
  const [cardDisplayNumber, setCardDisplayNumber] = useState("4242 •••• •••• 4242");
  const [cardExpiry, setCardExpiry] = useState("12/29");
  const [cardCvvDisplay, setCardCvvDisplay] = useState("•••");
  const [cardPreset, setCardPreset] = useState<"visa_test_success" | "mastercard_test_success" | "rupay_test_success" | "test_card_decline">("visa_test_success");
  const [cardLast4, setCardLast4] = useState("4242");

  // Net Banking state
  const [bankCode, setBankCode] = useState("HDFC");

  // Result state
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [resultTxnRef, setResultTxnRef] = useState<string | null>(null);
  const [resultTimestamp, setResultTimestamp] = useState<string>("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const selectTestCard = (
    brand: "Visa" | "Mastercard" | "RuPay",
    preset: "visa_test_success" | "mastercard_test_success" | "rupay_test_success" | "test_card_decline",
    last4: string,
    masked: string
  ) => {
    setCardBrand(brand);
    setCardPreset(preset);
    setCardLast4(last4);
    setCardDisplayNumber(masked);
  };

  const validateBeforePay = (): string | null => {
    if (method === "UPI") {
      if (!/^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9]{2,32}$/.test(upiId.trim())) {
        return "Please enter a valid UPI ID (e.g. name@okicici or fail@okicici).";
      }
    } else if (method === "CARD") {
      if (!cardHolder.trim()) return "Cardholder name is required.";
      if (!/^\d{4}$/.test(cardLast4)) return "Please select a valid simulated test card.";
      if (!/^\d{2}\/\d{2}$/.test(cardExpiry.trim())) return "Please enter a valid test expiry (MM/YY).";
    } else if (method === "NET_BANKING") {
      if (!bankCode) return "Please select a bank.";
    }
    return null;
  };

  const executePaymentRequest = async (bankAuthAction?: "authorize" | "decline") => {
    if (isSubmitting) return;
    const validationErr = validateBeforePay();
    if (validationErr) {
      setErrorMsg(validationErr);
      return;
    }

    setErrorMsg(null);
    setIsSubmitting(true);
    setStage("processing");
    setProcessingStepIdx(0);

    try {
      for (let i = 1; i < PROCESSING_STEPS.length; i++) {
        await new Promise((r) => setTimeout(r, 280));
        setProcessingStepIdx(i);
      }

      const payload: Record<string, unknown> = {
        payment_method: method,
        provider_order_id: pendingOrder.providerOrderId,
        amount: pendingOrder.totalAmount,
      };

      if (method === "UPI") {
        payload.upi_app = upiApp;
        payload.upi_id = upiId.trim();
      } else if (method === "CARD") {
        payload.card_brand = cardBrand;
        payload.card_last4 = cardLast4;
        payload.card_preset = cardPreset;
      } else if (method === "NET_BANKING") {
        payload.bank_code = bankCode;
        payload.bank_auth_action = bankAuthAction || "authorize";
      }

      const res = await api.payments.verify(pendingOrder.orderId, payload);
      const txnRef = res.transaction_reference || `MPAY_TXN_${Date.now()}`;
      const ts = new Date().toLocaleString();
      setResultTxnRef(txnRef);
      setResultTimestamp(ts);
      setStage("success");
      onSuccess({
        orderId: pendingOrder.orderId,
        orderNumber: pendingOrder.orderNumber,
        txnRef,
        method,
        amount: pendingOrder.totalAmount,
        timestamp: ts,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Payment could not be completed.";
      setErrorMsg(msg);
      setStage("failed");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePayNowClick = () => {
    const validationErr = validateBeforePay();
    if (validationErr) {
      setErrorMsg(validationErr);
      return;
    }
    if (method === "NET_BANKING" && stage === "select") {
      setErrorMsg(null);
      setStage("bank_auth");
      return;
    }
    void executePaymentRequest("authorize");
  };

  const handleCancelPayment = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      await api.payments.verify(pendingOrder.orderId, {
        action: "cancel",
        payment_method: method,
      });
    } catch {
      // Expected 400 cancellation response
    } finally {
      setIsSubmitting(false);
      onReturnToCheckout();
    }
  };

  return (
    <div className="space-y-4 my-2">
      {/* Mandatory Prominent Disclosure */}
      <div className="p-3 rounded-xl bg-amber-500/15 border border-amber-500/40 flex items-center gap-2 text-[11px] font-bold text-amber-800 dark:text-amber-300">
        <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
        <span>SIMULATED PAYMENT — NO REAL MONEY WILL BE CHARGED.</span>
      </div>

      {/* MediApp Pay Brand Header & Order Summary */}
      <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 space-y-2.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="p-1.5 rounded-lg bg-sky-600 text-white">
              <Lock className="h-3.5 w-3.5" />
            </div>
            <span className="font-extrabold text-sm text-slate-900 dark:text-white tracking-tight">
              MediApp <span className="text-sky-600 dark:text-sky-400">Pay</span>
            </span>
          </div>
          <span className="text-[11px] font-mono text-slate-500">
            Order {pendingOrder.orderNumber}
          </span>
        </div>
        <div className="flex items-baseline justify-between pt-2 border-t border-slate-200 dark:border-slate-800">
          <span className="text-xs text-slate-500 dark:text-slate-400">Payable Amount (Server Verified)</span>
          <span className="text-xl font-extrabold text-slate-900 dark:text-white">
            ₹{pendingOrder.totalAmount.toFixed(2)}
          </span>
        </div>
      </div>

      {/* STAGE 1: Payment Method Selection */}
      {stage === "select" && (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-2 text-xs">
            <button
              type="button"
              onClick={() => { setMethod("UPI"); setErrorMsg(null); }}
              className={`p-2.5 rounded-xl border font-semibold flex flex-col items-center gap-1 cursor-pointer transition-all ${
                method === "UPI"
                  ? "border-sky-500 bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300"
                  : "border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400"
              }`}
            >
              <Smartphone className="h-4 w-4" />
              <span>UPI</span>
            </button>
            <button
              type="button"
              onClick={() => { setMethod("CARD"); setErrorMsg(null); }}
              className={`p-2.5 rounded-xl border font-semibold flex flex-col items-center gap-1 cursor-pointer transition-all ${
                method === "CARD"
                  ? "border-sky-500 bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300"
                  : "border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400"
              }`}
            >
              <CreditCard className="h-4 w-4" />
              <span>Cards</span>
            </button>
            <button
              type="button"
              onClick={() => { setMethod("NET_BANKING"); setErrorMsg(null); }}
              className={`p-2.5 rounded-xl border font-semibold flex flex-col items-center gap-1 cursor-pointer transition-all ${
                method === "NET_BANKING"
                  ? "border-sky-500 bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300"
                  : "border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400"
              }`}
            >
              <Building2 className="h-4 w-4" />
              <span>Net Banking</span>
            </button>
          </div>

          {/* A. UPI Form */}
          {method === "UPI" && (
            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3 text-xs">
              <div className="grid grid-cols-4 gap-1.5">
                {(["Google Pay", "PhonePe", "Paytm", "BHIM"] as const).map((app) => (
                  <button
                    key={app}
                    type="button"
                    onClick={() => setUpiApp(app)}
                    className={`py-1.5 px-2 rounded-lg border text-[11px] font-semibold cursor-pointer ${
                      upiApp === app
                        ? "border-sky-500 bg-sky-500/10 text-sky-600 dark:text-sky-300"
                        : "border-slate-200 dark:border-slate-800 text-slate-500"
                    }`}
                  >
                    {app}
                  </button>
                ))}
              </div>
              <div>
                <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 block mb-1">
                  Simulated UPI ID ({upiApp})
                </label>
                <input
                  id="input-mpay-upi"
                  type="text"
                  value={upiId}
                  onChange={(e) => setUpiId(e.target.value)}
                  placeholder="e.g. customer@okicici"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 text-xs"
                />
                <p className="text-[10px] text-slate-400 mt-1">
                  Test tip: Use <code className="text-emerald-500">customer@okicici</code> for success or <code className="text-rose-400">fail@okicici</code> for simulated decline.
                </p>
              </div>
            </div>
          )}

          {/* B. Cards Form (Test-only, never stores/transmits real PAN/CVV) */}
          {method === "CARD" && (
            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3 text-xs">
              <div className="p-2 rounded-lg bg-rose-500/10 border border-rose-500/20 text-[11px] text-rose-700 dark:text-rose-300 font-semibold">
                Do NOT enter real card details. Select a simulated test card below.
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button type="button" onClick={() => selectTestCard("Visa", "visa_test_success", "4242", "4242 •••• •••• 4242")} className={`p-2 rounded-lg border text-left text-[11px] cursor-pointer ${cardPreset === "visa_test_success" ? "border-sky-500 bg-sky-500/10" : "border-slate-200 dark:border-slate-800"}`}>
                  <div className="font-bold">Visa Test</div>
                  <div className="font-mono text-slate-400">•••• 4242</div>
                </button>
                <button type="button" onClick={() => selectTestCard("Mastercard", "mastercard_test_success", "5555", "5555 •••• •••• 5555")} className={`p-2 rounded-lg border text-left text-[11px] cursor-pointer ${cardPreset === "mastercard_test_success" ? "border-sky-500 bg-sky-500/10" : "border-slate-200 dark:border-slate-800"}`}>
                  <div className="font-bold">Mastercard Test</div>
                  <div className="font-mono text-slate-400">•••• 5555</div>
                </button>
                <button type="button" onClick={() => selectTestCard("RuPay", "rupay_test_success", "6070", "6070 •••• •••• 6070")} className={`p-2 rounded-lg border text-left text-[11px] cursor-pointer ${cardPreset === "rupay_test_success" ? "border-sky-500 bg-sky-500/10" : "border-slate-200 dark:border-slate-800"}`}>
                  <div className="font-bold">RuPay Test</div>
                  <div className="font-mono text-slate-400">•••• 6070</div>
                </button>
                <button type="button" onClick={() => selectTestCard("Visa", "test_card_decline", "0002", "4000 •••• •••• 0002")} className={`p-2 rounded-lg border text-left text-[11px] cursor-pointer ${cardPreset === "test_card_decline" ? "border-rose-500 bg-rose-500/10" : "border-slate-200 dark:border-slate-800"}`}>
                  <div className="font-bold text-rose-400">Test Decline</div>
                  <div className="font-mono text-slate-400">•••• 0002</div>
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="col-span-2">
                  <label className="text-[10px] uppercase text-slate-400 block mb-1">Cardholder Name</label>
                  <input type="text" value={cardHolder} onChange={(e) => setCardHolder(e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs" />
                </div>
                <div className="col-span-2">
                  <label className="text-[10px] uppercase text-slate-400 block mb-1">Simulated Card ({cardBrand})</label>
                  <input type="text" readOnly value={cardDisplayNumber} className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-950 font-mono text-xs text-slate-500" />
                </div>
                <div>
                  <label className="text-[10px] uppercase text-slate-400 block mb-1">Expiry</label>
                  <input type="text" value={cardExpiry} onChange={(e) => setCardExpiry(e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono text-xs" />
                </div>
                <div>
                  <label className="text-[10px] uppercase text-slate-400 block mb-1">Test CVV</label>
                  <input type="password" readOnly value={cardCvvDisplay} className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-950 font-mono text-xs text-slate-500" />
                </div>
              </div>
            </div>
          )}

          {/* C. Net Banking Form */}
          {method === "NET_BANKING" && (
            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2 text-xs">
              <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 block">
                Select Indian Bank (Simulated)
              </label>
              <select
                id="select-mpay-bank"
                value={bankCode}
                onChange={(e) => setBankCode(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 text-xs"
              >
                {INDIAN_BANKS.map((b) => (
                  <option key={b.code} value={b.code}>{b.name}</option>
                ))}
              </select>
            </div>
          )}

          {errorMsg && (
            <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs font-semibold text-rose-600 dark:text-rose-400">
              {errorMsg}
            </div>
          )}

          <div className="space-y-2">
            <button
              id="btn-mpay-pay-now"
              type="button"
              disabled={isSubmitting}
              onClick={handlePayNowClick}
              className="w-full py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-bold text-xs shadow-md cursor-pointer disabled:opacity-50"
            >
              Pay ₹{pendingOrder.totalAmount.toFixed(2)} Now
            </button>
            <button
              id="btn-mpay-cancel"
              type="button"
              disabled={isSubmitting}
              onClick={() => void handleCancelPayment()}
              className="w-full py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold text-xs cursor-pointer"
            >
              Cancel Payment
            </button>
          </div>
        </div>
      )}

      {/* STAGE 2: Simulated Net Banking Authentication Screen */}
      {stage === "bank_auth" && (
        <div className="p-4 rounded-xl border border-sky-500/30 bg-white dark:bg-slate-900 space-y-3 text-xs">
          <div className="font-bold text-slate-900 dark:text-white">
            Simulated Bank Authentication — {INDIAN_BANKS.find((b) => b.code === bankCode)?.name}
          </div>
          <p className="text-slate-500 dark:text-slate-400">
            Confirm simulated Net Banking authorization for ₹{pendingOrder.totalAmount.toFixed(2)}. No real bank website is contacted.
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void executePaymentRequest("authorize")}
              className="flex-1 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer"
            >
              Authorize Payment
            </button>
            <button
              type="button"
              onClick={() => void executePaymentRequest("decline")}
              className="flex-1 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-semibold cursor-pointer"
            >
              Simulate Decline
            </button>
          </div>
          <button
            type="button"
            onClick={() => setStage("select")}
            className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-700 cursor-pointer"
          >
            <ArrowLeft className="h-3 w-3" />
            <span>Back to methods</span>
          </button>
        </div>
      )}

      {/* STAGE 3: Processing Animation */}
      {stage === "processing" && (
        <div className="p-6 rounded-2xl border border-sky-500/30 bg-sky-500/5 text-center space-y-3">
          <Loader2 className="h-10 w-10 text-sky-500 animate-spin mx-auto" />
          <div className="text-sm font-bold text-slate-900 dark:text-white">
            {PROCESSING_STEPS[processingStepIdx]}
          </div>
          <p className="text-[11px] text-slate-500">
            Please do not close this window while MediApp Pay finalizes your transaction.
          </p>
        </div>
      )}

      {/* STAGE 4: Success Screen */}
      {stage === "success" && (
        <div className="p-5 rounded-2xl border border-emerald-500/40 bg-emerald-500/10 space-y-3 text-xs">
          <div className="text-center space-y-1.5">
            <CheckCircle2 className="h-10 w-10 text-emerald-500 mx-auto" />
            <h3 className="text-base font-extrabold text-emerald-700 dark:text-emerald-300">
              Payment Successful
            </h3>
            <p className="text-[11px] text-emerald-700/80 dark:text-emerald-400">
              SIMULATED PAYMENT — NO REAL MONEY WAS CHARGED.
            </p>
          </div>
          <div className="p-3 rounded-xl bg-white dark:bg-slate-950 border border-emerald-500/20 space-y-1.5">
            <div className="flex justify-between">
              <span className="text-slate-500">Transaction Ref</span>
              <span className="font-mono font-bold text-slate-900 dark:text-white">{resultTxnRef}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Order ID</span>
              <span className="font-mono font-semibold">{pendingOrder.orderNumber}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Amount Paid</span>
              <span className="font-bold text-emerald-600 dark:text-emerald-400">₹{pendingOrder.totalAmount.toFixed(2)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Method</span>
              <span className="font-semibold">{method}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Date &amp; Time</span>
              <span className="text-slate-600 dark:text-slate-300">{resultTimestamp}</span>
            </div>
          </div>
          <div className="flex gap-2 pt-1">
            {onViewOrders && (
              <button type="button" onClick={onViewOrders} className="flex-1 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer">
                View Order
              </button>
            )}
            <button type="button" onClick={onReturnToCheckout} className="flex-1 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-semibold cursor-pointer">
              Continue Shopping
            </button>
          </div>
        </div>
      )}

      {/* STAGE 5: Failure Screen with Safe Retry */}
      {stage === "failed" && (
        <div className="p-5 rounded-2xl border border-rose-500/40 bg-rose-500/10 space-y-3 text-xs">
          <div className="text-center space-y-1.5">
            <XCircle className="h-10 w-10 text-rose-500 mx-auto" />
            <h3 className="text-base font-extrabold text-rose-700 dark:text-rose-300">
              Payment Failed
            </h3>
            <p className="text-rose-600 dark:text-rose-400 font-medium">
              {errorMsg || "Simulated payment declined."}
            </p>
          </div>
          <div className="flex gap-2 pt-1">
            <button
              id="btn-mpay-retry"
              type="button"
              onClick={() => { setErrorMsg(null); setStage("select"); }}
              className="flex-1 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-bold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Retry Payment</span>
            </button>
            <button
              type="button"
              onClick={() => void handleCancelPayment()}
              className="flex-1 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-semibold cursor-pointer"
            >
              Return to Checkout
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
