const restartKey = 'json-studio-restart';
const checkInterval = 5 * 60 * 1000;

export function restoreRestartState() {
  try {
    const saved = sessionStorage.getItem(restartKey);
    if (saved !== null) sessionStorage.removeItem(restartKey);
    return JSON.parse(saved);
  } catch {
    return null;
  }
}

export async function setupUpdates(snapshot) {
  if (location.protocol === 'file:' || !('serviceWorker' in navigator)) return;

  const serviceWorker = navigator.serviceWorker;
  const notice = document.getElementById('update-notice');
  const message = document.getElementById('update-message');
  const restart = document.getElementById('update-restart');
  const later = document.getElementById('update-later');
  let controller = serviceWorker.controller;
  const registration = await serviceWorker.register('./sw.js', { updateViaCache: 'none' });
  let dismissedWorker;
  let activatedWhileOpen = false;
  let restarting = false;
  let lastCheck = 0;
  let restartTimeout;

  function show(text) {
    notice.hidden = false;
    message.textContent = text;
  }

  function offerUpdate() {
    if (registration.waiting && registration.waiting !== dismissedWorker && controller && !restarting) {
      show('Update ready');
    }
  }

  function watchInstall(worker) {
    if (!worker) return;
    worker.addEventListener('statechange', offerUpdate);
    offerUpdate();
  }

  function saveForRestart() {
    try {
      sessionStorage.setItem(restartKey, JSON.stringify(snapshot()));
      return true;
    } catch {
      show('This document could not be saved for the restart. Copy or download it before closing the app.');
      return false;
    }
  }

  function handleControllerChange() {
    const previous = controller;
    controller = serviceWorker.controller;
    if (!previous || !controller || previous === controller) return;
    activatedWhileOpen = true;
    if (!restarting) {
      show('Restart to finish the update');
      return;
    }
    clearTimeout(restartTimeout);
    if (saveForRestart()) {
      location.reload();
    } else {
      restarting = false;
      restart.disabled = false;
      later.disabled = false;
      restoreRestartState();
    }
  }

  restart.addEventListener('click', () => {
    const waiting = registration.waiting;
    if ((!waiting && !activatedWhileOpen) || !saveForRestart()) return;
    if (!waiting) {
      location.reload();
      return;
    }
    restarting = true;
    restart.disabled = true;
    later.disabled = true;
    show('Restarting…');
    restartTimeout = setTimeout(() => {
      restarting = false;
      restart.disabled = false;
      later.disabled = false;
      restoreRestartState();
      show('The update is taking longer than expected. Try restarting again.');
    }, 15000);
    waiting.postMessage({ type: 'ACTIVATE_UPDATE' });
  });

  later.addEventListener('click', () => {
    dismissedWorker = registration.waiting;
    notice.hidden = true;
  });

  function checkForUpdate(force = false) {
    const now = Date.now();
    if (!navigator.onLine || (!force && now - lastCheck < 60000)) return;
    lastCheck = now;
    registration.update().catch(() => {});
  }

  serviceWorker.addEventListener('controllerchange', handleControllerChange);
  handleControllerChange();
  registration.addEventListener('updatefound', () => watchInstall(registration.installing));
  watchInstall(registration.installing);
  offerUpdate();
  window.addEventListener('focus', () => checkForUpdate());
  window.addEventListener('online', () => checkForUpdate(true));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkForUpdate();
  });
  window.setInterval(() => {
    if (document.visibilityState === 'visible') checkForUpdate();
  }, checkInterval);
  checkForUpdate(true);
}
