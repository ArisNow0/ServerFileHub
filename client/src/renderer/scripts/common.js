(() => {
  const pages = Object.freeze({
    connection: 'serverfilehub_connection.html',
    files: 'serverfilehub_files.html',
    transfers: 'serverfilehub_transfers.html',
    overview: 'serverfilehub_server_overview.html'
  });
  const notificationStyles = {
    success: 'border-success/50 text-success',
    error: 'border-danger/60 text-dark-error',
    warning: 'border-warning/50 text-warning',
    info: 'border-dark-outline-variant text-dark-on-surface'
  };
  const stateListeners = new Set();
  let state = {
    connectionStatus: 'disconnected',
    currentPage: 'connection',
    serverInfo: null,
    serverUrl: null,
    lastConnectionError: null,
    revision: -1
  };
  let pageKey = null;
  let navigationPending = false;
  let appStateEventsRegistered = false;
  let transferEventsRegistered = false;
  let routeHandlerRegistered = false;
  let navigationGuard = null;
  let noticeTimer;

  function notify(message, type = 'info', options = {}) {
    let notice = document.getElementById('serverfilehub-notice');
    if (!notice) {
      notice = document.createElement('div');
      notice.id = 'serverfilehub-notice';
      notice.className = 'fixed bottom-12 right-6 z-50 max-w-[min(90vw,32rem)] px-gutter-lg py-gutter-sm rounded-md bg-dark-surface-container-high border shadow-lg flex items-start gap-gutter-md';
      notice.setAttribute('aria-live', 'polite');
      notice.setAttribute('role', 'status');
      const text = document.createElement('span');
      text.dataset.noticeText = '';
      text.className = 'flex-1';
      const close = document.createElement('button');
      close.type = 'button';
      close.textContent = '×';
      close.setAttribute('aria-label', 'Dismiss notification');
      close.className = 'text-dark-on-surface-variant hover:text-dark-on-surface';
      close.addEventListener('click', () => { notice.hidden = true; });
      notice.append(text, close);
      document.body.append(notice);
    }

    const severity = notificationStyles[type] ? type : 'info';
    const persistent = options.persistent ?? severity === 'error';
    notice.className = `fixed bottom-12 right-6 z-50 max-w-[min(90vw,32rem)] px-gutter-lg py-gutter-sm rounded-md bg-dark-surface-container-high border shadow-lg flex items-start gap-gutter-md ${notificationStyles[severity]}`;
    notice.setAttribute('role', severity === 'error' ? 'alert' : 'status');
    notice.querySelector('[data-notice-text]').textContent = String(message);
    notice.hidden = false;
    clearTimeout(noticeTimer);
    if (!persistent) {
      noticeTimer = setTimeout(() => { notice.hidden = true; }, 4000);
    }
  }

  function publishState(snapshot) {
    if (!snapshot || typeof snapshot !== 'object'
        || !['disconnected', 'connecting', 'connected', 'auth_error', 'connection_error'].includes(snapshot.connectionStatus)
        || typeof snapshot.currentPage !== 'string' || !pages[snapshot.currentPage]
        || !Number.isInteger(snapshot.revision)
        || Number(snapshot.revision) < state.revision) return;

    const previousStatus = state.connectionStatus;
    state = {
      connectionStatus: snapshot.connectionStatus,
      currentPage: snapshot.currentPage,
      serverInfo: snapshot.serverInfo || null,
      serverUrl: snapshot.serverUrl || null,
      lastConnectionError: snapshot.lastConnectionError || null,
      revision: Number(snapshot.revision)
    };
    updateConnectionCard();
    for (const listener of stateListeners) listener({ ...state });

    if (state.connectionStatus !== 'connected' && pageKey !== 'connection') {
      void navigate('connection');
    } else if (previousStatus === 'connected' && state.connectionStatus !== 'connected') {
      notify(state.lastConnectionError || 'The server connection was lost.', 'error');
    }
  }

  function updateConnectionCard() {
    const serverUrl = state.serverUrl ? new URL(state.serverUrl) : null;
    for (const element of document.querySelectorAll('[data-connection-name]')) {
      element.textContent = serverUrl ? serverUrl.host : 'No active connection';
    }
    for (const element of document.querySelectorAll('[data-connection-address]')) {
      element.textContent = serverUrl ? serverUrl.origin : '';
    }
    for (const element of document.querySelectorAll('[data-connection-state]')) {
      element.textContent = state.connectionStatus === 'connected' ? 'Connected' : 'Disconnected';
      const indicator = element.closest('[data-connection-status]')?.querySelector('[data-connection-dot]');
      if (indicator) indicator.className = `w-2 h-2 rounded-full ${state.connectionStatus === 'connected' ? 'bg-success' : 'bg-dark-outline'}`;
    }
  }

  function updateTransferCount(transfers) {
    if (!Array.isArray(transfers)) return;
    const activeCount = transfers.filter((transfer) => transfer
      && ['queued', 'active'].includes(transfer.status)).length;
    for (const badge of document.querySelectorAll('[data-transfer-count]')) {
      badge.textContent = String(activeCount);
      badge.setAttribute('aria-label', `${activeCount} active transfers`);
    }
  }

  function subscribeTransferCount() {
    if (transferEventsRegistered || !document.querySelector('[data-transfer-count]')) return;
    transferEventsRegistered = true;
    window.serverFileHub.onTransfersChanged(updateTransferCount);
    window.serverFileHub.getTransfers()
      .then(updateTransferCount)
      .catch(() => {
        for (const badge of document.querySelectorAll('[data-transfer-count]')) {
          badge.textContent = '!';
          badge.setAttribute('aria-label', 'Transfer status unavailable');
        }
      });
  }

  async function navigate(page) {
    if (!pages[page] || navigationPending) return;
    if (page === state.currentPage && page === pageKey) return;
    navigationPending = true;
    try {
      if (navigationGuard && !await navigationGuard(page)) return;
      await window.serverFileHub.navigate(page);
    } catch {
      notify('Could not open the requested page.', 'error');
    } finally {
      navigationPending = false;
    }
  }

  async function initPage(page) {
    if (!pages[page]) throw new Error('Unknown renderer page.');
    pageKey = page;
    if (!appStateEventsRegistered) {
      window.serverFileHub.onAppStateChanged(publishState);
      appStateEventsRegistered = true;
    }

    try {
      publishState(await window.serverFileHub.getAppState());
    } catch {
      notify('Application state is unavailable. Reopen the application and try again.', 'error');
      return { status: state, active: false };
    }

    if (page !== 'connection' && state.connectionStatus !== 'connected') {
      await navigate('connection');
      return { status: state, active: false };
    }

    subscribeTransferCount();

    if (!routeHandlerRegistered) {
      document.addEventListener('click', async (event) => {
        if (!(event.target instanceof Element)) return;
        const link = event.target.closest('a[data-route]');
        if (!link || navigationPending) return;
        const targetPage = link.dataset.route;
        if (!pages[targetPage]) return;

        event.preventDefault();
        try {
          const latestState = await window.serverFileHub.getAppState();
          publishState(latestState);
          await navigate(targetPage);
        } catch {
          notify('Could not verify the active connection.', 'error');
          await navigate('connection');
        }
      });
      routeHandlerRegistered = true;
    }

    return { status: state, active: true };
  }

  function subscribeState(listener) {
    if (typeof listener !== 'function') throw new TypeError('A state listener is required.');
    stateListeners.add(listener);
    listener({ ...state });
    return () => stateListeners.delete(listener);
  }

  function setNavigationGuard(guard) {
    if (guard !== null && typeof guard !== 'function') {
      throw new TypeError('A navigation guard must be a function.');
    }
    navigationGuard = guard;
    return () => {
      if (navigationGuard === guard) navigationGuard = null;
    };
  }

  window.serverFileHubUI = Object.freeze({
    initPage,
    notify,
    navigate,
    getState: () => ({ ...state }),
    subscribeState,
    setNavigationGuard
  });
})();
