import { useEffect, useRef, useState } from 'react';

/** After this many failed connects, try only every five minutes. A permanently
 * broken stream must not turn an open tab into a stream of requests. */
const MAX_ATTEMPTS = 5;
const IDLE_DELAY_MS = 5 * 60_000;
const BASE_DELAY_MS = 5000;
const MAX_DELAY_MS = 60000;

export function useListingsSSE() {
  // The map re-runs its filtered search. It only needs to know that there
  // have been inserts since that search started.
  const updatesPending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const eventSourceRef = useRef<EventSource | null>(null);

  useEffect(() => {
    let mounted = true;
    let attempts = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    // Set when the server reports the deployment cannot support change streams.
    // That is a configuration fact, so retrying can never succeed.
    let giveUp = false;

    const connect = () => {
      const eventSource = new EventSource('/api/listings/stream');
      eventSourceRef.current = eventSource;

      eventSource.onopen = () => {
        // A listing may have arrived while the stream was reconnecting.
        if (attempts > 0) updatesPending.current = true;
      };

      eventSource.onmessage = (event) => {
        if (!mounted) return;
        try {
          const parsed = JSON.parse(event.data);

          if (parsed.type === 'unsupported') {
            giveUp = true;
            setError('Live updates unavailable on this deployment');
            eventSource.close();
            return;
          }

          if (parsed.type === 'error') {
            setError('Live updates interrupted');
            return;
          }

          // A listing or a heartbeat. Opening proves nothing: a broken stream
          // also opens, reports its error and closes.
          attempts = 0;
          if (parsed.type === 'new_listing' && parsed.data) {
            setError(null);
            updatesPending.current = true;
          }
        } catch {
          // Ignore parse errors
        }
      };

      eventSource.onerror = () => {
        if (!mounted) return;
        eventSource.close();
        if (giveUp) return;

        attempts += 1;
        const failing = attempts > MAX_ATTEMPTS;
        setError(failing ? 'Live updates unavailable' : 'SSE connection lost');
        // Exponential backoff: a server that is down stays down for a while,
        // and a fixed 5s retry turns one broken tab into a request flood.
        const delay = failing ? IDLE_DELAY_MS : Math.min(BASE_DELAY_MS * 2 ** (attempts - 1), MAX_DELAY_MS);
        retryTimer = setTimeout(() => {
          if (mounted) connect();
        }, delay);
      };
    };

    // Someone is looking again: retry a lost stream now.
    const onVisible = () => {
      if (document.hidden || giveUp || eventSourceRef.current?.readyState !== EventSource.CLOSED) return;
      if (retryTimer) clearTimeout(retryTimer);
      attempts = 1;
      connect();
    };

    connect();
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      mounted = false;
      document.removeEventListener('visibilitychange', onVisible);
      if (retryTimer) clearTimeout(retryTimer);
      eventSourceRef.current?.close();
    };
  }, []);

  return { updatesPending, error };
}
