"use client";

import { useEffect, useRef, useState } from "react";

export interface RealtimeEvent {
  id: number;
  event_type: string;
  order_id?: string | null;
  pharmacy_id?: number | null;
  customer_id?: number | null;
  delivery_person_id?: number | null;
  payload?: Record<string, unknown>;
  created_at: string;
}

interface UseRealtimeSyncOptions {
  enabled: boolean;
  onEvent?: (event: RealtimeEvent) => void;
  onSync?: () => void;
}

export function useRealtimeSync({ enabled, onEvent, onSync }: UseRealtimeSyncOptions) {
  const [connectionState, setConnectionState] = useState<"idle" | "connected" | "reconnecting" | "polling">("idle");
  const lastEventIdRef = useRef<number>(0);
  const seenIdsRef = useRef<Set<number>>(new Set());
  const onEventRef = useRef(onEvent);
  const onSyncRef = useRef(onSync);

  useEffect(() => {
    onEventRef.current = onEvent;
  }, [onEvent]);

  useEffect(() => {
    onSyncRef.current = onSync;
  }, [onSync]);

  useEffect(() => {
    if (!enabled || typeof window === "undefined") {
      setConnectionState("idle");
      return;
    }

    let closed = false;
    let es: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let retryCount = 0;

    const dispatchEvent = (ev: RealtimeEvent) => {
      if (seenIdsRef.current.has(ev.id)) return;
      seenIdsRef.current.add(ev.id);
      if (seenIdsRef.current.size > 500) {
        const first = seenIdsRef.current.values().next().value;
        if (first !== undefined) seenIdsRef.current.delete(first);
      }
      if (ev.id > lastEventIdRef.current) {
        lastEventIdRef.current = ev.id;
      }
      onEventRef.current?.(ev);
      onSyncRef.current?.();
    };

    const pollOnce = async () => {
      if (closed) return;
      try {
        const token = localStorage.getItem("mediapp_token") || sessionStorage.getItem("mediapp_token");
        const headers: HeadersInit = { Accept: "application/json" };
        if (token) headers["Authorization"] = `Bearer ${token}`;
        const res = await fetch(`/api/events/poll?since=${lastEventIdRef.current}`, {
          credentials: "include",
          headers,
        });
        if (!res.ok) return;
        const data = await res.json();
        const events: RealtimeEvent[] = data.events || [];
        for (const ev of events) {
          dispatchEvent(ev);
        }
        if (typeof data.latest_id === "number" && data.latest_id > lastEventIdRef.current) {
          lastEventIdRef.current = data.latest_id;
        }
      } catch {
        // Ignore transient network errors during poll
      }
    };

    const startPollingFallback = () => {
      if (closed || pollTimer) return;
      setConnectionState("polling");
      void pollOnce();
      pollTimer = setInterval(() => {
        void pollOnce();
      }, 8000);
    };

    const connectSSE = () => {
      if (closed) return;
      const token = localStorage.getItem("mediapp_token") || sessionStorage.getItem("mediapp_token");
      const params = new URLSearchParams();
      params.set("since", String(lastEventIdRef.current));
      if (token) params.set("token", token);

      try {
        es = new EventSource(`/api/events/stream?${params.toString()}`, { withCredentials: true });
      } catch {
        startPollingFallback();
        return;
      }

      es.addEventListener("connected", (msg: MessageEvent) => {
        if (closed) return;
        setConnectionState("connected");
        const wasReconnect = retryCount > 0;
        retryCount = 0;
        try {
          const parsed = JSON.parse(msg.data);
          if (typeof parsed.latest_id === "number" && parsed.latest_id > lastEventIdRef.current) {
            lastEventIdRef.current = parsed.latest_id;
          }
        } catch {
          // ignore
        }
        if (wasReconnect) {
          onSyncRef.current?.();
        }
      });

      const knownTypes = [
        "order.created",
        "order.accepted",
        "order.packed",
        "order.ready_for_pickup",
        "order.assigned",
        "order.out_for_delivery",
        "order.picked_up",
        "order.delivered",
        "order.rejected",
        "order.cancelled",
        "inventory.updated",
        "pharmacy.created",
        "pharmacy.updated",
        "delivery.earnings_updated",
      ];

      for (const t of knownTypes) {
        es.addEventListener(t, (msg: MessageEvent) => {
          if (closed) return;
          try {
            const ev = JSON.parse(msg.data) as RealtimeEvent;
            dispatchEvent(ev);
          } catch {
            // ignore
          }
        });
      }

      es.onerror = () => {
        if (closed) return;
        es?.close();
        es = null;
        retryCount += 1;
        if (retryCount > 4) {
          startPollingFallback();
          return;
        }
        setConnectionState("reconnecting");
        const delayMs = Math.min(15000, 1000 * Math.pow(2, retryCount - 1));
        retryTimer = setTimeout(() => {
          connectSSE();
        }, delayMs);
      };
    };

    connectSSE();

    return () => {
      closed = true;
      es?.close();
      if (retryTimer) clearTimeout(retryTimer);
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [enabled]);

  return { connectionState };
}
