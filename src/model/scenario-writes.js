// Scenario changes are validated by the worker before they apply. A change applies only to the scenario
// version it was made from, and only one change is pending at a time, so a late reply never overwrites
// edits made in between.

/**
 * `current()` returns the scenario `{ snapshot, version }`; `commit(snapshot, options)` applies a validated one.
 * `write(make, options)` runs `make(snapshot)` (usually a worker request) and commits its result.
 * It rejects with `pending` while another write runs, and with `stale` when the scenario changed meanwhile.
 */
export function createScenarioWriter({ current, commit, stale, pending }) {
  let running = false;
  return {
    pending: () => running,
    async write(make, options) {
      if (running) throw pending;
      running = true;
      const base = current();
      try {
        const next = await make(base.snapshot);
        if (current().version !== base.version) throw stale;
        commit(next, options);
        return next;
      } finally {
        running = false;
      }
    },
  };
}
