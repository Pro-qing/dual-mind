import { useEffect, useRef } from 'react';

/** Coalesce revisions received during a read and retry a transient failure on the same revision. */
export function useRevisionLoad(
  scope: string | false,
  revision: string,
  load: (active: () => boolean) => Promise<void>,
) {
  const current = useRef({ revision, load });
  current.current = { revision, load };
  const wake = useRef<() => void>(() => {});
  useEffect(() => {
    if (scope === false) {
      return;
    }
    let active = true;
    let busy = false;
    let seen: string | undefined;
    let attempted: string | undefined;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      const { revision, load } = current.current;
      if (!active || busy || seen === revision) {
        return;
      }
      if (attempted !== revision) {
        failures = 0;
      }
      attempted = revision;
      busy = true;
      try {
        await load(() => active);
        seen = revision;
      } catch {
        failures++;
      } finally {
        busy = false;
      }
      if (!active) {
        return;
      }
      if (current.current.revision !== revision) {
        void refresh();
      } else if (seen !== revision && failures <= 3) {
        timer = setTimeout(refresh, 150 * 2 ** (failures - 1));
      }
    };
    wake.current = () => {
      clearTimeout(timer);
      void refresh();
    };
    wake.current();
    return () => {
      active = false;
      clearTimeout(timer);
      wake.current = () => {};
    };
  }, [scope]);
  useEffect(() => wake.current(), [revision]);
}
