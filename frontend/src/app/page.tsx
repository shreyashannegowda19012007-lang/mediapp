"use client";

import React, { useState, useEffect } from "react";
import { PortalLandingView } from "@/components/portals/PortalLandingView";
import { CustomerPortalView } from "@/components/portals/CustomerPortalView";
import { PharmacyPortalView } from "@/components/portals/PharmacyPortalView";
import { AdminPortalView } from "@/components/portals/AdminPortalView";
import { DeliveryPortalView } from "@/components/portals/DeliveryPortalView";
import { CartDrawer } from "@/components/cart/CartDrawer";
import { RxUploadModal } from "@/components/prescriptions/RxUploadModal";
import { AccessRestricted } from "@/components/auth/AccessRestricted";
import { AuthModal } from "@/components/auth/AuthModal";
import { useAuthStore } from "@/store/useAuthStore";
import { useCartStore } from "@/store/useCartStore";
import { X } from "lucide-react";

export type PortalType = "landing" | "customer" | "pharmacy" | "admin" | "delivery";

export default function Home() {
  const [currentPortal, setCurrentPortal] = useState<PortalType>("landing");
  const [isRxModalOpen, setIsRxModalOpen] = useState(false);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const { user, isSessionRestoring, fetchSession, switchRole } = useAuthStore();
  const { fetchCart, setIsOpen: setIsCartOpen } = useCartStore();

  useEffect(() => {
    if (typeof window === "undefined") return;

    const params = new URLSearchParams(window.location.search);
    const loginSuccess = params.get("login_success");
    const token = params.get("token");
    const role = params.get("role");
    const authError = params.get("auth_error");
    const portalParam = params.get("portal");

    if (token) {
      localStorage.setItem("mediapp_token", token);
    }

    let initialPortal: PortalType = "landing";

    if (portalParam && ["customer", "pharmacy", "admin", "delivery"].includes(portalParam.toLowerCase())) {
      initialPortal = portalParam.toLowerCase() as PortalType;
      localStorage.setItem("mediapp_active_portal", initialPortal);
    } else if (loginSuccess) {
      if (role && ["customer", "pharmacy", "admin", "delivery"].includes(role.toLowerCase())) {
        initialPortal = role.toLowerCase() as PortalType;
      } else {
        initialPortal = "customer";
      }
      localStorage.setItem("mediapp_active_portal", initialPortal);
    } else {
      const savedPortal = localStorage.getItem("mediapp_active_portal");
      if (savedPortal && ["customer", "pharmacy", "admin", "delivery"].includes(savedPortal.toLowerCase())) {
        initialPortal = savedPortal.toLowerCase() as PortalType;
      }
    }

    queueMicrotask(() => {
      setCurrentPortal(initialPortal);
      if (authError) {
        if (authError === "access_denied") {
          setAuthNotice("Google access denied: Ensure your Google account is added as a Test User on the Google Cloud Console OAuth consent screen.");
        } else if (authError === "missing_oauth_params") {
          setAuthNotice("Google authentication cancelled or missing authorization code.");
        } else {
          setAuthNotice(authError);
        }
      }
    });

    if (loginSuccess || authError || token) {
      window.history.replaceState({}, document.title, window.location.pathname);
    }

    // Restore authenticated session first, then restore & sync persistent cart
    fetchSession().then(() => {
      fetchCart();
    }).catch(() => {
      fetchCart();
    });
  }, [fetchSession, fetchCart]);

  const handleSelectPortal = async (portal: "customer" | "pharmacy" | "admin" | "delivery") => {
    setCurrentPortal(portal);
    if (typeof window !== "undefined") {
      localStorage.setItem("mediapp_active_portal", portal);
    }
    try {
      await switchRole(portal);
    } catch {
      // Ignore
    }
  };

  const handleBackToPortals = () => {
    setCurrentPortal("landing");
    if (typeof window !== "undefined") {
      localStorage.setItem("mediapp_active_portal", "landing");
    }
  };

  const isAdminAuthorized = Boolean(user && user.role === "admin");

  return (
    <div className="min-h-screen bg-[#070b14] text-slate-100 font-sans">
      {authNotice && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 max-w-lg w-full px-4">
          <div className="bg-[#0f172a]/95 border border-amber-500/40 text-amber-200 px-4 py-3 rounded-xl shadow-2xl flex items-center justify-between text-xs font-semibold backdrop-blur-md">
            <span>Authentication Notice: {authNotice}</span>
            <button
              onClick={() => setAuthNotice(null)}
              className="text-slate-400 hover:text-white ml-3 p-1 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
              aria-label="Dismiss notice"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}
      {/* 1. Landing Page with 4 Portal Cards */}
      {currentPortal === "landing" && (
        <PortalLandingView onSelectPortal={handleSelectPortal} />
      )}

      {/* 2. Customer Portal (A-Z Brand Search, AI Scanner, AI Ailment Specialist) */}
      {currentPortal === "customer" && (
        <CustomerPortalView
          onBackToPortals={handleBackToPortals}
          onOpenCart={() => setIsCartOpen(true)}
        />
      )}

      {/* 3. Pharmacy Partner Portal (Live GPS Orders, Stepper & Daily Inventory) */}
      {currentPortal === "pharmacy" && (
        <PharmacyPortalView onBackToPortals={handleBackToPortals} />
      )}

      {/* 4. Admin Portal (Live Feed, Stats, Partner Pharmacies List & Management) - Auth Protected */}
      {currentPortal === "admin" && (
        isSessionRestoring ? (
          <div className="flex flex-col items-center justify-center min-h-[60vh] gap-3 text-slate-400">
            <div className="w-6 h-6 border-2 border-sky-400 border-t-transparent rounded-full animate-spin" />
            <span className="text-xs font-medium">Validating administrator session...</span>
          </div>
        ) : isAdminAuthorized ? (
          <AdminPortalView onBackToPortals={handleBackToPortals} />
        ) : (
          <AccessRestricted
            attemptedTab="Hospital Administrator"
            currentRole={user?.role || "customer"}
            onResetToDefault={handleBackToPortals}
            onOpenRoleModal={() => setShowAuthModal(true)}
          />
        )
      )}

      {/* 5. Delivery Partner Portal (Pending Deliveries, OTP Verification & Earnings Chart) */}
      {currentPortal === "delivery" && (
        <DeliveryPortalView onBackToPortals={handleBackToPortals} />
      )}

      {/* Slide-over Cart Drawer for Customer Checkout */}
      {currentPortal === "customer" && (
        <CartDrawer
          onOrderPlaced={() => {
            setIsCartOpen(false);
          }}
          onOpenUploadRx={() => setIsRxModalOpen(true)}
          onOpenAuth={() => setShowAuthModal(true)}
        />
      )}

      {/* Prescription Upload Modal */}
      {isRxModalOpen && (
        <RxUploadModal
          isOpen={isRxModalOpen}
          onClose={() => setIsRxModalOpen(false)}
          onUploadSuccess={() => {
            setIsRxModalOpen(false);
          }}
        />
      )}

      {/* Authentication & Role Modal */}
      {showAuthModal && (
        <AuthModal
          isOpen={showAuthModal}
          onClose={() => setShowAuthModal(false)}
        />
      )}
    </div>
  );
}
