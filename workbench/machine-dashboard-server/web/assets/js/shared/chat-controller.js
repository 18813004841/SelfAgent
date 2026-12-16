// Portable across the dashboard and the standalone MCP app. No DOM or transport dependencies.
export function createChatController({scope, send, onBusy, onError}) {
  const pending = new Set();
  const watches = new Map();
  let disposed = false;

  async function submit(draft, key = "default") {
    if (disposed || !draft?.message?.trim() || pending.has(key)) return false;
    pending.add(key);
    try {
      onBusy?.(key, true);
      const accepted = await send(draft, key);
      return !disposed && accepted !== false;
    } catch (error) {
      if (!disposed) onError?.(error, key);
      return false;
    } finally {
      pending.delete(key);
      if (!disposed) onBusy?.(key, false);
    }
  }

  function stop(key) {
    const current = watches.get(key);
    if (!current) return;
    watches.delete(key);
    if (scope) scope.clearInterval(current.timer);
    else window.clearInterval(current.timer);
  }

  // Only apply data from the latest watch for a given key. No overlapping reads.
  async function watch(key, {read, apply, fail, interval = 1000, immediate = true}) {
    if (disposed) return;
    stop(key);
    const job = {reading: false};
    watches.set(key, job);
    const current = () => watches.get(key) === job;
    async function tick() {
      if (job.reading || !current()) return;
      job.reading = true;
      try {
        const data = await read();
        if (!current()) return;
        const keepWatching = await apply(data);
        if (keepWatching === false && current()) stop(key);
      } catch (error) {
        if (!current()) return;
        const retry = fail?.(error);
        if (retry !== true && current()) stop(key);
      } finally {
        job.reading = false;
      }
    }
    job.timer = (scope || window).setInterval(tick, interval);
    if (immediate) await tick();
  }

  function dispose() {
    disposed = true;
    for (const key of watches.keys()) stop(key);
    pending.clear();
  }
  scope?.signal.addEventListener("abort", dispose, {once: true});
  return {submit, busy: (key = "default") => pending.has(key), watch, stop, dispose};
}
