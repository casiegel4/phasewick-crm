/** Per-key fixed-window counter for sign-in attempts. Expired windows are swept so the map cannot grow without bound. */
const SWEEP_ABOVE = 500;

export function createLoginLimiter(limit: () => number, windowMs: () => number, now: () => number = Date.now) {
  const attempts = new Map<string, { count: number; resetAt: number }>();
  const sweep = (t: number) => { for (const [k, a] of attempts) if (a.resetAt < t) attempts.delete(k); };
  return {
    /** Records an attempt for `key` and returns true when it is over the limit. */
    hit(key: string): boolean {
      const t = now();
      if (attempts.size > SWEEP_ABOVE) sweep(t);
      const a = attempts.get(key);
      if (!a || a.resetAt < t) { attempts.set(key, { count: 1, resetAt: t + windowMs() }); return false; }
      a.count++;
      return a.count > limit();
    },
    get size() { return attempts.size; }
  };
}
