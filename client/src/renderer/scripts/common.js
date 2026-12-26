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
    filesDirectory: '/',
    rememberDirectory: true,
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
      filesDirectory: snapshot.filesDirectory || '/',
      locationPaths: snapshot.locationPaths || {},
      rememberDirectory: snapshot.rememberDirectory !== false,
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
      && ['queued', 'preparing', 'active'].includes(transfer.status)).length;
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

  async function openSettings() {
    if (document.getElementById('transfer-settings')) return;
    const api = window.serverFileHub;
    const dialog = document.createElement('dialog');
    dialog.id = 'transfer-settings';
    dialog.className = 'm-auto w-[560px] max-w-[95vw] max-h-[92vh] overflow-y-auto rounded-lg border border-dark-outline-variant bg-dark-surface-container p-gutter-xl text-dark-on-surface shadow-xl backdrop:bg-black/60';
    dialog.setAttribute('aria-labelledby', 'settings-title');
    const field = 'rounded-md border border-dark-outline-variant bg-dark-surface px-3 py-1 text-dark-on-surface';
    const row = 'flex items-center justify-between gap-3';
    const sizeField = (name, label, units) => `
      <label class="${row}">${label}
        <span class="flex gap-2">
          <input type="number" name="${name}" min="0.000001" step="any" class="${field} w-24" required>
          <select name="${name}Unit" class="${field}" aria-label="${label} units">
            <option value="0">Unlimited</option>
            ${units.map(([value, unit]) => `<option value="${value}">${unit}</option>`).join('')}
          </select>
        </span>
      </label>`;
    const rates = [[1024, 'KB/s'], [1048576, 'MB/s']];
    dialog.innerHTML = `
      <h2 id="settings-title" class="font-title text-title-md">Settings</h2>
      <form class="mt-4 flex flex-col gap-3 text-sm">
        ${sizeField('maxUploadBytes', 'Maximum upload file size', [[1048576, 'MB'], [1073741824, 'GB']])}
        <output id="effective-limit" class="text-dark-on-surface-variant"></output>
        <label class="${row}">Maximum simultaneous transfers
          <input type="number" name="maxConcurrent" min="1" max="10" required class="${field} w-24">
        </label>
        ${sizeField('uploadRate', 'Upload speed per transfer', rates)}
        ${sizeField('downloadRate', 'Download speed per transfer', rates)}
        <div class="border-t border-dark-outline-variant pt-3">
          <div class="${row}">Default download directory
            <span class="flex gap-2">
              <button type="button" id="choose-folder" class="${field}">Change</button>
              <button type="button" id="reset-folder" class="${field}">Reset to default</button>
            </span>
          </div>
          <p id="download-folder" class="mt-2 break-all font-mono text-dark-on-surface-variant"></p>
        </div>
        <label class="${row}">When file already exists
          <select name="collision" class="${field}">
            <option value="ask">Ask every time</option><option value="skip">Skip</option>
            <option value="rename">Rename automatically</option>
            <option value="overwrite">Confirm overwrite</option>
          </select>
        </label>
        <label class="${row}">Maximum retry attempts
          <input type="number" name="retries" min="0" max="10" required class="${field} w-24">
        </label>
        <label class="${row}">Retry delay (seconds)
          <input type="number" name="retryDelay" min="1" max="300" required class="${field} w-24">
        </label>
        <label class="${row}">Maximum history entries
          <input type="number" name="historyLimit" min="1" max="1000" required class="${field} w-24">
        </label>
        <label><input type="checkbox" name="notifications"> Show transfer notifications</label>
        <label><input type="checkbox" name="rememberDirectory"> Remember the open folder between tabs</label>
        <p role="alert" class="text-danger"></p>
        <div class="flex justify-end gap-3">
          <button type="button" id="cancel-settings" class="${field}">Cancel</button>
          <button type="submit" class="px-4 py-2 rounded-md bg-accent text-on-accent">Save</button>
        </div>
      </form>`;
    const form = dialog.querySelector('form');
    const inputs = form.elements;
    const errorMessage = dialog.querySelector('[role="alert"]');
    const folder = dialog.querySelector('#download-folder');
    const save = dialog.querySelector('[type="submit"]');
    let directoryAction = 'keep';
    let settings;
    document.body.append(dialog);
    try {
      settings = await api.getTransferSettings();
    } catch {
      dialog.remove();
      notify('Could not load settings.', 'error');
      return;
    }
    const sizes = ['maxUploadBytes', 'uploadRate', 'downloadRate'];
    const bytes = name => Math.round(Number(inputs[name].value) * Number(inputs[name + 'Unit'].value));
    const updateLimits = () => {
      for (const name of sizes) {
        const input = inputs[name];
        input.disabled = inputs[name + 'Unit'].value === '0';
        input.setCustomValidity(!input.disabled && (bytes(name) < 1 || !Number.isSafeInteger(bytes(name))
          || (name !== 'maxUploadBytes' && bytes(name) > 1024 ** 3)) ? 'Enter a valid limit.' : '');
      }
      const limit = Math.min(bytes('maxUploadBytes') || Infinity, settings.serverLimit || Infinity);
      const format = value => `${Number((value / 1048576).toFixed(2))} MB`;
      dialog.querySelector('#effective-limit').textContent = settings.serverLimit
        ? `Server: ${format(settings.serverLimit)} • Effective: ${format(limit)}`
        : 'Server limit unknown. The server still enforces its own limit.';
    };
    for (const name of sizes) {
      const value = settings[name];
      const unit = value >= 1073741824 && name === 'maxUploadBytes' ? 1073741824
        : value >= 1048576 || name === 'maxUploadBytes' ? 1048576 : 1024;
      inputs[name + 'Unit'].value = value ? String(unit) : '0';
      inputs[name].value = value ? value / unit : 1;
    }
    for (const name of ['maxConcurrent', 'retries', 'retryDelay', 'historyLimit', 'collision']) {
      inputs[name].value = settings[name];
    }
    inputs.notifications.checked = settings.notifications;
    inputs.rememberDirectory.checked = state.rememberDirectory;
    folder.textContent = settings.downloadDirectory || settings.defaultDirectory;
    form.addEventListener('input', updateLimits);
    updateLimits();
    dialog.querySelector('#choose-folder').addEventListener('click', async () => {
      try {
        const selected = await api.chooseDownloadDirectory();
        if (selected) {
          folder.textContent = selected;
          directoryAction = 'choose';
        }
      } catch {
        errorMessage.textContent = 'Could not select this directory.';
      }
    });
    dialog.querySelector('#reset-folder').addEventListener('click', () => {
      folder.textContent = settings.defaultDirectory;
      directoryAction = 'reset';
    });
    dialog.querySelector('#cancel-settings').addEventListener('click', () => dialog.close());
    form.addEventListener('submit', async event => {
      event.preventDefault();
      save.disabled = true;
      try {
        await api.saveTransferSettings({
          maxUploadBytes: bytes('maxUploadBytes'), uploadRate: bytes('uploadRate'),
          downloadRate: bytes('downloadRate'), maxConcurrent: Number(inputs.maxConcurrent.value),
          retries: Number(inputs.retries.value), retryDelay: Number(inputs.retryDelay.value),
          historyLimit: Number(inputs.historyLimit.value), collision: inputs.collision.value,
          notifications: inputs.notifications.checked, directoryAction
        });
        publishState(await api.setRememberDirectory(inputs.rememberDirectory.checked));
        dialog.close();
      } catch {
        save.disabled = false;
        errorMessage.textContent = 'Could not save settings. Check the values and try again.';
      }
    });
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.showModal();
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
        if (event.target.closest('[data-action="console"]')) {
          try {
            await window.serverFileHub.openConsole();
          } catch (error) {
            notify(error.message.replace(/^.*Error: /, ''), 'error');
          }
          return;
        }
        if (event.target.closest('[data-action="settings"]')) {
          openSettings();
          return;
        }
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
