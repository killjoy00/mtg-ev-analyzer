import { useCallback, useEffect, useRef } from 'react';
import { AppState, Dimensions, Platform, type View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { readSession, subscribeSession } from '@/src/storage/session';
import * as sponsorshipApi from '@/src/api/sponsorships';
import { config } from '@/src/config';

type VisitState = { visit: string; started: boolean; seen: Set<string> };
type MeasuredRect = { x: number; y: number; w: number; h: number };

// A transient correlation value, never an account identifier or credential.
function visitId() {
  return sponsorshipApi.createVisitId?.()
    ?? globalThis.crypto?.randomUUID?.()
    ?? 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));
}

function unrefTimer(handle: ReturnType<typeof setTimeout>) {
  // Measurement should never keep a non-interactive runtime alive.
  (handle as unknown as { unref?: () => void }).unref?.();
}

export function measureNode(node: View, timeoutMs = 1500): Promise<MeasuredRect | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (rect: MeasuredRect | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(rect);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    unrefTimer(timer);
    try {
      node.measureInWindow((x, y, w, h) => finish(
        Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w) && Number.isFinite(h)
          ? { x, y, w, h }
          : null,
      ));
    } catch {
      finish(null);
    }
  });
}

export function useInventoryAnchors() {
  const nodes = useRef<Record<string, View | null>>({});
  const refs = useRef<Record<string, (node: View | null) => void>>({});
  const visits = useRef<Map<string, VisitState>>(new Map());
  const anchor = useCallback((slot: string) => {
    let setter = refs.current[slot];
    if (!setter) {
      setter = (node: View | null) => {
        nodes.current[slot] = node;
      };
      refs.current[slot] = setter;
    }
    return setter;
  }, []);
  const resetVisits = useCallback(() => {
    visits.current.clear();
  }, []);
  return { nodes, visits, anchor, resetVisits };
}

type Anchors = ReturnType<typeof useInventoryAnchors>;
type InventoryProps = {
  surface: string;
  nodes: Anchors['nodes'];
  visits?: Anchors['visits'];
  active?: boolean;
};

export function Inventory(props: InventoryProps) {
  if (config.screenshots.fixtures || (Platform?.OS !== 'ios' && Platform?.OS !== 'android')) return null;
  return <NativeInventory {...props} />;
}

function NativeInventory({ surface, nodes, visits, active = true }: InventoryProps) {
  const activeRef = useRef(active);
  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  useFocusEffect(useCallback(() => {
    const visitState: VisitState = visits?.current.get(surface) ?? { visit: visitId(), started: false, seen: new Set<string>() };
    visits?.current.set(surface, visitState);
    const { seen } = visitState;
    const since = new Map<string, number>();
    const startedAt = Date.now();
    let live = true;
    let busy = false;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let identity: Awaited<ReturnType<typeof readSession>> = null;

    const reset = () => {
      live = false;
      if (pollTimer !== null) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
      since.clear();
    };

    const sample = async () => {
      if (!live || busy || !activeRef.current || AppState.currentState !== 'active') {
        if (!activeRef.current || AppState.currentState !== 'active') since.clear();
        return;
      }
      busy = true;
      try {
        const session = identity ?? await readSession();
        if (!session || !live || !activeRef.current) return;
        if (!visitState.started) {
          identity = session;
          visitState.started = true;
          const adopted = sponsorshipApi.consumeDeliveryVisit?.(session, surface);
          if (adopted) {
            visitState.visit = adopted.visit;
            void adopted.ok.then((recorded) => {
              if (!recorded && live && activeRef.current) {
                void sponsorshipApi.observeInventory?.(session, surface, visitState.visit, [])?.catch(() => {});
              }
            }).catch(() => {});
          } else {
            void sponsorshipApi.observeInventory?.(session, surface, visitState.visit, [])?.catch(() => {});
          }
        } else if (!identity) {
          identity = session;
        }
        const { height, width } = Dimensions.get('window');
        const batch: string[] = [];
        await Promise.all(Object.entries(nodes.current).map(async ([slot, node]) => {
          if (!node || seen.has(slot)) return;
          const rect = await measureNode(node);
          const now = Date.now();
          if (!live || !activeRef.current || AppState.currentState !== 'active' || !rect) {
            since.delete(slot);
            return;
          }
          const area = Math.max(0, Math.min(width, rect.x + rect.w) - Math.max(0, rect.x))
            * Math.max(0, Math.min(height, rect.y + rect.h) - Math.max(0, rect.y));
          if (!(rect.w * rect.h > 0 && area >= (rect.w * rect.h) / 2)) {
            since.delete(slot);
          } else if (!since.has(slot)) {
            since.set(slot, now);
          } else if (now - since.get(slot)! >= 1000) {
            batch.push(slot);
            seen.add(slot);
            since.delete(slot);
          }
        }));
        if (live && activeRef.current && batch.length && AppState.currentState === 'active') {
          void sponsorshipApi.observeInventory?.(session, surface, visitState.visit, batch)?.catch(() => {});
        }
      } finally {
        busy = false;
      }
    };

    const schedule = () => {
      if (!live) return;
      const elapsed = Date.now() - startedAt;
      if (elapsed >= 120000) return;
      const delay = elapsed < 10000 ? 350 : 1000;
      pollTimer = setTimeout(() => {
        pollTimer = null;
        if (!live) return;
        if (activeRef.current && (!visitState.started || Object.keys(nodes.current).some((k) => nodes.current[k] && !seen.has(k)))) {
          void sample().catch(() => {});
        } else if (!activeRef.current) {
          since.clear();
        }
        schedule();
      }, delay);
      unrefTimer(pollTimer);
    };

    schedule();
    const unsubscribe = subscribeSession((next) => {
      if (identity && (identity.playerToken !== next?.playerToken || identity.accountToken !== next?.accountToken)) {
        visits?.current.delete(surface);
        reset();
      }
    });
    const listener = AppState.addEventListener('change', () => since.clear());
    return () => {
      reset();
      unsubscribe();
      listener.remove();
    };
  }, [surface, nodes, visits]));
  return null;
}
