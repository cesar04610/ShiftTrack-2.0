import { registerSW } from 'virtual:pwa-register';
// A new version waits until nobody is working: reloading ends the session of whoever is signed in.
// It enters by itself at the sign-in screen, because the computers of the store never close their
// window and would otherwise keep running an old version for weeks.
const SESSION = 'shifttrack-signed-in',
  IDLE = 20_000,
  CHECK = 60 * 60_000;
let waiting = false,
  touched: number | null = null;
for (const type of ['pointerdown', 'keydown', 'input'])
  window.addEventListener(type, () => (touched = Date.now()), { capture: true, passive: true });
const apply = registerSW({
  immediate: true,
  onNeedRefresh() {
    waiting = true;
  },
  onRegisteredSW(_url, registration) {
    // The browser only looks for a new version when a page opens.
    if (registration)
      setInterval(() => navigator.onLine && registration.update().catch(() => {}), CHECK);
  },
});
// While someone is signed in, in this window or in another one of this browser, nothing reloads.
export function holdUpdates() {
  const done = new AbortController();
  let release = () => {};
  navigator.locks
    .request(
      SESSION,
      { mode: 'shared', signal: done.signal },
      () => new Promise<void>((resolve) => (release = resolve)),
    )
    .catch(() => {});
  return () => {
    done.abort();
    release();
  };
}
export function updateWhenIdle() {
  const attempt = () => {
    // Not in the middle of typing the name or the password.
    if (!waiting || (touched !== null && Date.now() - touched < IDLE)) return;
    void navigator.locks.request(SESSION, { ifAvailable: true }, async (free) => {
      if (!free) return;
      waiting = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), {
        once: true,
      });
      await apply();
    });
  };
  const timer = setInterval(attempt, 1_000);
  return () => clearInterval(timer);
}
