import { useSearchParams } from 'react-router';

/**
 * The tab of a Finance page lives in the address (`?tab=billing`), so a link, a Fix button or a reload lands on the same tab.
 * `aliases` keep older addresses working after tabs were merged (`?tab=adjustments` opens Billing). `clear` lists address keys that
 * belong to one tab only and are dropped when the person switches tab.
 */
export function useTabParam(ids: readonly string[], opts: { aliases?: Record<string, string>; fallback?: string; clear?: string[] } = {}) {
  const [params, setParams] = useSearchParams();
  const raw = params.get('tab');
  const requested = raw && opts.aliases?.[raw] ? opts.aliases[raw] : raw;
  const tab = requested && ids.includes(requested) ? requested : (opts.fallback && ids.includes(opts.fallback) ? opts.fallback : (ids[0] ?? ''));
  const setTab = (value: string) =>
    setParams((p) => {
      const next = new URLSearchParams(p);
      next.set('tab', value);
      for (const key of opts.clear ?? []) next.delete(key);
      return next;
    });
  return { tab, setTab, raw, params, setParams };
}
