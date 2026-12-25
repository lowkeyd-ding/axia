'use client';

/**
 * useFxRates
 * React hook that fetches and caches dated valuation rates.
 * Always returns a non-null FxRates (missing prices stay unavailable until loaded).
 *
 * import { useFxRates } from '@/lib/hooks/useFxRates';
 * const { rates, loading } = useFxRates();
 */

import { useState, useMemo, useEffect, useCallback } from 'react';
import type { FxRates } from '@/lib/fx';
import { emptyRates, forValuation, retainToday } from '@/lib/fx';
import { getBusinessDate } from '@/lib/businessDate';

let pending: Promise<FxRates> | undefined;

let last: FxRates | undefined;
const listeners = new Set<(rates: FxRates) => void>();

export function refreshFxRates(): Promise<FxRates> {
  pending ??= fetch('/api/rates', { cache: 'no-store', signal: AbortSignal.timeout(11000) })
    .then(async response => {
      if (!response.ok) return emptyRates();
      const data: FxRates = await response.json();
      return { ...data, asOf: data.asOf ?? getBusinessDate() };
    })
    .catch(emptyRates)
    .then(next => {
      last = retainToday(next, last);
      for (const notify of listeners) notify(last);
      return last;
    })
    .finally(() => { pending = undefined; });
  return pending;
}

export function useFxRates() {
  const [rates, setRates] = useState<FxRates>(() => last?.asOf === getBusinessDate() ? last : emptyRates());
  const [loading, setLoading] = useState(true);
  const valuation = useMemo(() => forValuation(rates), [rates]);

  const load = useCallback(async () => {
    setLoading(true);
    await refreshFxRates();
    setLoading(false);
  }, []);

  useEffect(() => {
    listeners.add(setRates);
    void refreshFxRates().then(() => setLoading(false));
    const refresh = () => { if (document.visibilityState === 'visible') void load(); };
    const timer = window.setInterval(refresh, 300000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      listeners.delete(setRates);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [load]);

  return { rates, valuation, loading, refresh: load };
}
