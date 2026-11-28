// Scenario changes are validated by the worker before they apply. A change applies only to the scenario
// version it was made from, and only one change is pending at a time, so a late reply never overwrites
// edits or replacements made in between.

/**
 * `current()` returns the scenario `{ snapshot, version }`; `commit(snapshot)` applies a validated one.
 * `write(make, apply = commit)` runs `make(snapshot)` (usually a worker request) and applies its result.
 * It rejects with `pending` while another write runs, and with `stale` when the scenario changed meanwhile.
 * `abandon()` releases the lock for a replacement that does not wait: the pending write then ends as stale.
 */
export function createScenarioWriter({ current, commit, stale, pending }) {
  let running;
  return {
    pending: () => running !== undefined,
    abandon() { running = undefined; },
    async write(make, apply = commit) {
      if (running) throw pending;
      const token = running = {};
      const base = current();
      try {
        const next = await make(base.snapshot);
        if (current().version !== base.version) throw stale;
        apply(next);
        return next;
      } finally {
        if (running === token) running = undefined;
      }
    },
  };
}
