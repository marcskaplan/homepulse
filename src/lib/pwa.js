/**
 * Progressive Web App (PWA) client helpers: standalone detection, iOS Safari check,
 * and service worker registration with safe update prompts.
 */

export function isStandalonePwa() {
  if (typeof window === 'undefined') return false;
  try {
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true
    );
  } catch {
    return false;
  }
}

export function isIosSafari() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIos =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && Number(navigator.maxTouchPoints || 0) > 1);
  if (!isIos) return false;
  const isSafariEngine = /Safari/.test(ua);
  const isOtherBrowser = /CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo/.test(ua);
  return isSafariEngine && !isOtherBrowser;
}

export function registerServiceWorker({ onUpdateReady } = {}) {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return () => {};
  }

  const host = window.location.hostname;
  const isLocal = host === 'localhost' || host === '127.0.0.1';
  if (window.location.protocol !== 'https:' && !isLocal) {
    return () => {};
  }

  let registrationRef = null;
  let reloading = false;

  const onControllerChange = () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  };

  let waitingForUserReload = false;
  const handleControllerChange = () => {
    if (waitingForUserReload) {
      onControllerChange();
    }
  };
  navigator.serviceWorker.addEventListener('controllerchange', handleControllerChange);

  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible' && registrationRef) {
      registrationRef.update().catch(() => null);
    }
  };
  document.addEventListener('visibilitychange', onVisibilityChange);

  navigator.serviceWorker
    .register('/sw.js', { scope: '/' })
    .then((registration) => {
      registrationRef = registration;

      if (registration.waiting && navigator.serviceWorker.controller) {
        waitingForUserReload = true;
        onUpdateReady?.(registration);
      }

      registration.addEventListener('updatefound', () => {
        const newWorker = registration.installing;
        if (!newWorker) return;
        newWorker.addEventListener('statechange', () => {
          if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
            waitingForUserReload = true;
            onUpdateReady?.(registration);
          }
        });
      });
    })
    .catch(() => null);

  return () => {
    navigator.serviceWorker.removeEventListener('controllerchange', handleControllerChange);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  };
}

export function applyServiceWorkerUpdate(registration) {
  if (registration?.waiting) {
    registration.waiting.postMessage({ type: 'SKIP_WAITING' });
  }
}
