// One request or release at a time. An eligibility change invalidates a
// pending request even if playback resumes before the browser answers.
export function createWakeLock(status) {
  let api;
  try {
    if (window.isSecureContext && typeof navigator.wakeLock?.request === 'function') {
      api = navigator.wakeLock;
    }
  } catch {
    // Access to the API itself can be blocked.
  }

  let wanted = false;
  let pending = false;
  let revision = 0;
  let sentinel;

  function report() {
    let state;
    if (!api) state = 'Unavailable';
    else if (pending) state = wanted ? 'Requesting' : 'Releasing';
    else if (sentinel) state = wanted ? 'Active' : 'Release failed';
    else state = wanted ? 'Unavailable' : 'Inactive';
    const message = `Screen wake lock: ${state}`;
    if (status.textContent !== message) status.textContent = message;
  }

  async function release(lock) {
    // Give a transient release failure one more cleanup attempt. If both
    // fail, retain the live handle so we never acquire a second one.
    for (let attempt = 0; attempt < 2 && sentinel === lock; attempt++) {
      try {
        await lock.release();
        sentinel = undefined;
      } catch {
        if (lock.released) sentinel = undefined;
      }
    }
  }

  async function reconcile() {
    const start = revision;
    pending = true;
    report();
    if (wanted) {
      try {
        const lock = await api.request('screen');
        if (!lock.released) {
          sentinel = lock;
          lock.addEventListener('release', () => {
            if (sentinel !== lock) return;
            sentinel = undefined;
            // Revocation is not a reason to immediately request again.
            report();
          }, { once: true });
        }
      } catch {
        // Denial is normal, e.g. under a battery saving policy.
      }
    }
    if (sentinel && (!wanted || start !== revision)) await release(sentinel);
    pending = false;
    if (start !== revision && wanted && !sentinel) return reconcile();
    report();
  }

  report();
  return function update(eligible, retry = false) {
    if (!api) return;
    if (eligible !== wanted) {
      wanted = eligible;
      revision++;
    } else if (!retry || pending || wanted === Boolean(sentinel)) return;
    if (pending) report();
    else if (wanted !== Boolean(sentinel)) void reconcile();
    else report();
  };
}
