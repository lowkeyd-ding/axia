'use client';

/**
 * useFxRates
 * React hook that fetches and caches dated valuation rates.
 * Always returns a non-null FxRates (missing prices stay unavailable until loaded).
 *
 * import { useFxRates } from '@/lib/hooks/useFxRates';
 * const { rates, loading } = useFxRates();
 */

import { useState, useEffect, useCallback } from 'react';
import type { FxRates } from '@/lib/fx';
import { emptyRates } from '@/lib/fx';
import { getBusinessDate } from '@/lib/businessDate';

let pending: Promise<FxRates> | undefined;

function getFxRates(): Promise<FxRates> {
  pending ??= fetch('/api/rates', { cache: 'no-store' })
    .then(async response => {
      if (!response.ok) return emptyRates();
      const data: FxRates = await response.json();
      return data.asOf && data.asOf !== getBusinessDate() ? emptyRates() : data;
    })
    .catch(emptyRates)
    .finally(() => { pending = undefined; });
  return pending;
}

export function useFxRates() {
  const [rates, setRates] = useState<FxRates>(emptyRates);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await getFxRates();
      setRates(r);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    getFxRates().then((nextRates) => {
      if (!active) return;
      setRates(nextRates);
      setLoading(false);
    });
    const refresh = () => { if (document.visibilityState === 'visible') void load(); };
    const timer = window.setInterval(refresh, 300000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [load]);

  return { rates, loading, refresh: load };
}
