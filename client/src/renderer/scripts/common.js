(() => {
  const { t } = window.serverFileHubI18n;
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
    language: 'en',
    serverInfo: null,
    serverUrl: null,
    lastConnectionError: null,
    revision: -1
  };
  let pageKey = null;
  let languages = [];
  let clientVersion;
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
      close.setAttribute('aria-label', t('Dismiss notification'));
      close.className = 'text-dark-on-surface-variant hover:text-dark-on-surface';
      close.addEventListener('click', () => { notice.hidden = true; });
      notice.append(text, close);
      document.body.append(notice);
    }

    const severity = notificationStyles[type] ? type : 'info';
    const persistent = options.persistent ?? severity === 'error';
    notice.className = `fixed bottom-12 right-6 z-50 max-w-[min(90vw,32rem)] px-gutter-lg py-gutter-sm rounded-md bg-dark-surface-container-high border shadow-lg flex items-start gap-gutter-md ${notificationStyles[severity]}`;
    notice.setAttribute('role', severity === 'error' ? 'alert' : 'status');
    notice.querySelector('[data-notice-text]').textContent = t(String(message));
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
      language: snapshot.language || 'en',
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
      element.textContent = serverUrl ? serverUrl.host : t('No active connection');
    }
    for (const element of document.querySelectorAll('[data-connection-address]')) {
      element.textContent = serverUrl ? serverUrl.origin : '';
    }
    for (const element of document.querySelectorAll('[data-connection-state]')) {
      element.textContent = t(state.connectionStatus === 'connected' ? 'Connected' : 'Disconnected');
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
      badge.setAttribute('aria-label', t('{count} active transfers', { count: activeCount }));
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
          badge.setAttribute('aria-label', t('Transfer status unavailable'));
        }
      });
  }

  async function openSettings() {
    if (document.getElementById('transfer-settings')) return;
    const api = window.serverFileHub;
    const dialog = document.createElement('dialog');
    dialog.id = 'transfer-settings';
    dialog.setAttribute('aria-labelledby', 'settings-title');
    const row = (name, label, description, control) => `
      <div class="setting-row">
        <div class="setting-copy">
          <label for="setting-${name}">${label}</label>
          <p id="description-${name}">${description}</p>
        </div>
        <div class="setting-control">${control}</div>
      </div>`;
    const numberField = (name, label, description, min, max) => row(name, label, description,
      `<input type="number" id="setting-${name}" name="${name}" min="${min}" max="${max}" required
        aria-describedby="description-${name}">`);
    const checkbox = (name, label, description) => row(name, label, description,
      `<input type="checkbox" id="setting-${name}" name="${name}" aria-describedby="description-${name}">`);
    const sizeField = (name, label, description, units) => row(name, label, description, `
      <input type="number" id="setting-${name}" name="${name}" min="0.000001" step="any" required
        aria-describedby="description-${name}">
      <select name="${name}Unit" aria-describedby="description-${name}">
        <option value="0">Unlimited</option>
        ${units.map(([value, unit]) => `<option value="${value}">${unit}</option>`).join('')}
      </select>`);
    const rates = [[1024, 'KiB/s'], [1048576, 'MiB/s']];
    const sections = [
      ['general', 'General', 'language'],
      ['files', 'Files', 'folder'],
      ['transfers', 'Transfers', 'swap_vert'],
      ['retries', 'Retries', 'refresh'],
      ['history', 'History & alerts', 'history']
    ];
    dialog.innerHTML = `
      <form novalidate>
        <header>
          <h2 id="settings-title">Settings</h2>
          <button type="button" id="close-settings" aria-label="Close settings">×</button>
        </header>
        <div class="settings-layout">
          <nav aria-label="Settings sections">
            ${sections.map(([id, label, icon]) => `
              <button type="button" aria-controls="settings-${id}" aria-pressed="false">
                <span class="material-symbols-outlined" aria-hidden="true">${icon}</span>${label}
              </button>`).join('')}
          </nav>
          <div class="settings-panels">
            <section id="settings-general" hidden>
              <h3>General</h3>
              ${row('language', 'Interface language', 'Choose the language for menus, settings and notifications.', `
                <select name="language" id="setting-language" aria-describedby="description-language"></select>`)}
              <div class="setting-row">
                <div class="setting-copy">
                  <strong id="client-version"></strong>
                  <p id="update-status" role="status">Check GitHub for the latest client release.</p>
                </div>
                <div class="setting-control">
                  <button type="button" id="check-updates">Check for updates</button>
                  <button type="button" id="open-releases">Releases</button>
                </div>
              </div>
            </section>
            <section id="settings-files" hidden>
              <h3>Files</h3>
              ${checkbox('rememberDirectory', 'Remember open folders',
                'Return to the last folder when you switch back to Files. Each location remembers its own folder until you disconnect.')}
              ${row('downloadDirectory', 'Default download folder',
                'The Save dialog starts here. You can choose another folder for each file.', `
                <button type="button" id="setting-downloadDirectory" aria-describedby="description-downloadDirectory download-folder">Change</button>
                <button type="button" id="reset-folder">Reset</button>`)}
              <p id="download-folder"></p>
              ${row('collision', 'Existing files',
                'Choose what happens when the destination already contains a file with the same name. Replacing a file requires confirmation.', `
                <select id="setting-collision" name="collision" aria-describedby="description-collision">
                  <option value="ask">Ask every time</option><option value="skip">Skip</option>
                  <option value="rename">Rename automatically</option>
                  <option value="overwrite">Confirm overwrite</option>
                </select>`)}
            </section>
            <section id="settings-transfers" hidden>
              <h3>Transfers</h3>
              ${sizeField('maxUploadBytes', 'Maximum upload size',
                'Limit the size of each uploaded file. The server limit still applies when you choose Unlimited.',
                [[1048576, 'MiB'], [1073741824, 'GiB']])}
              <output id="effective-limit"></output>
              ${numberField('maxConcurrent', 'Simultaneous transfers',
                'Run up to 10 uploads and downloads at once. Extra files wait in the queue.', 1, 10)}
              ${sizeField('uploadRate', 'Upload speed',
                'Limit the speed of each upload separately. Choose Unlimited to remove the client speed cap.', rates)}
              ${sizeField('downloadRate', 'Download speed',
                'Limit the speed of each download separately. The limit also applies to files prepared for drag and drop.', rates)}
            </section>
            <section id="settings-retries" hidden>
              <h3>Retries</h3>
              ${numberField('retries', 'Automatic retries',
                'Retry temporary failures up to 10 times after the first attempt. Set this to 0 to turn off automatic retries.', 0, 10)}
              ${numberField('retryDelay', 'Delay between retries',
                'Wait 1 to 300 seconds before trying again. Other files can use the free slot while this transfer waits.', 1, 300)}
            </section>
            <section id="settings-history" hidden>
              <h3>History &amp; alerts</h3>
              ${numberField('historyLimit', 'History entries',
                'Keep up to 1,000 completed, failed or cancelled transfers. The oldest entries are removed first.', 1, 1000)}
              ${checkbox('notifications', 'Transfer notifications',
                'Show transfer updates in Files. Error messages remain visible when this option is off.')}
            </section>
          </div>
        </div>
        <footer>
          <p role="alert"></p>
          <button type="button" id="cancel-settings">Cancel</button>
          <button type="submit">Save</button>
        </footer>
      </form>`;
    const form = dialog.querySelector('form');
    const inputs = form.elements;
    const errorMessage = dialog.querySelector('[role="alert"]');
    const folder = dialog.querySelector('#download-folder');
    const save = dialog.querySelector('[type="submit"]');
    const menu = dialog.querySelectorAll('nav button');
    const panels = dialog.querySelectorAll('section');
    function showPanel(id) {
      for (const button of menu) button.setAttribute('aria-pressed', String(button.getAttribute('aria-controls') === id));
      for (const panel of panels) panel.hidden = panel.id !== id;
      dialog.querySelector('.settings-panels').scrollTop = 0;
    }
    for (const button of menu) {
      button.addEventListener('click', () => showPanel(button.getAttribute('aria-controls')));
    }
    showPanel('settings-general');
    window.serverFileHubI18n.localize(dialog);
    dialog.querySelector('#client-version').textContent = t('Client version {version}', { version: clientVersion });
    const check = dialog.querySelector('#check-updates');
    const status = dialog.querySelector('#update-status');
    check.addEventListener('click', async () => {
      check.disabled = true;
      status.textContent = t('Checking for updates…');
      try {
        const { latest, available } = await api.checkForUpdates();
        if (!latest) status.textContent = t('No published client releases found.');
        else if (available) status.textContent = t('Client version {version} is available.', { version: latest });
        else status.textContent = t('Your client is up to date.');
      } catch {
        status.textContent = t('Could not check GitHub. Try again later.');
      } finally {
        check.disabled = false;
      }
    });
    dialog.querySelector('#open-releases').addEventListener('click', async () => {
      try {
        await api.openReleases();
      } catch {
        status.textContent = t('Could not open the browser.');
      }
    });
    for (const { code, name } of languages) {
      inputs.language.add(new Option(name, code));
    }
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
    for (const name of sizes) {
      const label = dialog.querySelector(`label[for="setting-${name}"]`).textContent;
      inputs[name + 'Unit'].setAttribute('aria-label', t('{label} units', { label }));
    }
    const bytes = name => Math.round(Number(inputs[name].value) * Number(inputs[name + 'Unit'].value));
    const updateLimits = () => {
      for (const name of sizes) {
        const input = inputs[name];
        input.disabled = inputs[name + 'Unit'].value === '0';
        input.setCustomValidity(!input.disabled && (bytes(name) < 1 || !Number.isSafeInteger(bytes(name))
          || (name !== 'maxUploadBytes' && bytes(name) > 1024 ** 3)) ? t('Enter a valid limit.') : '');
      }
      const limit = Math.min(bytes('maxUploadBytes') || Infinity, settings.serverLimit || Infinity);
      const format = value => value >= 1073741824
        ? `${Number((value / 1073741824).toFixed(2))} GiB`
        : `${Number((value / 1048576).toFixed(2))} MiB`;
      dialog.querySelector('#effective-limit').textContent = settings.serverLimit
        ? t('Server: {server} • Effective: {limit}', { server: format(settings.serverLimit), limit: format(limit) })
        : t('Connect to a server to see its upload limit.');
    };
    for (const name of sizes) {
      const value = settings[name];
      const unit = value >= 1073741824 && name === 'maxUploadBytes' ? 1073741824
        : value >= 1048576 || name === 'maxUploadBytes' ? 1048576 : 1024;
      inputs[name + 'Unit'].value = value ? String(unit) : '0';
      inputs[name].value = value ? value / unit : 1;
    }
    for (const name of ['maxConcurrent', 'retries', 'retryDelay', 'historyLimit', 'collision', 'language']) {
      inputs[name].value = settings[name];
    }
    inputs.notifications.checked = settings.notifications;
    inputs.rememberDirectory.checked = state.rememberDirectory;
    folder.textContent = settings.downloadDirectory || settings.defaultDirectory;
    form.addEventListener('input', updateLimits);
    updateLimits();
    dialog.querySelector('#setting-downloadDirectory').addEventListener('click', async () => {
      errorMessage.textContent = '';
      try {
        const selected = await api.chooseDownloadDirectory();
        if (selected) {
          folder.textContent = selected;
          directoryAction = 'choose';
        }
      } catch {
        errorMessage.textContent = t('Could not select this directory.');
      }
    });
    dialog.querySelector('#reset-folder').addEventListener('click', () => {
      folder.textContent = settings.defaultDirectory;
      directoryAction = 'reset';
    });
    function closeSettings() {
      dialog.close();
      dialog.remove();
    }
    dialog.querySelector('#cancel-settings').addEventListener('click', closeSettings);
    dialog.querySelector('#close-settings').addEventListener('click', closeSettings);
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      if (!save.disabled) closeSettings();
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (save.disabled) return;
      const invalid = form.querySelector(':invalid');
      if (invalid) {
        showPanel(invalid.closest('section').id);
        invalid.reportValidity();
        return;
      }
      errorMessage.textContent = '';
      save.disabled = true;
      try {
        const changeLanguage = inputs.language.value !== settings.language;
        if (changeLanguage && navigationGuard && !await navigationGuard(pageKey)) {
          save.disabled = false;
          return;
        }
        await api.saveTransferSettings({
          language: inputs.language.value,
          maxUploadBytes: bytes('maxUploadBytes'), uploadRate: bytes('uploadRate'),
          downloadRate: bytes('downloadRate'), maxConcurrent: Number(inputs.maxConcurrent.value),
          retries: Number(inputs.retries.value), retryDelay: Number(inputs.retryDelay.value),
          historyLimit: Number(inputs.historyLimit.value), collision: inputs.collision.value,
          notifications: inputs.notifications.checked, directoryAction
        });
        publishState(await api.setRememberDirectory(inputs.rememberDirectory.checked));
        closeSettings();
        if (changeLanguage) window.location.reload();
      } catch {
        save.disabled = false;
        errorMessage.textContent = t('Could not save settings. Check the values and try again.');
      }
    });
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
      const snapshot = await window.serverFileHub.getAppState();
      const translations = await window.serverFileHub.getTranslations();
      languages = translations.languages;
      clientVersion = translations.version;
      window.serverFileHubI18n.initialize(snapshot.language, translations.messages);
      publishState(snapshot);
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
        const consoleButton = event.target.closest('[data-action="console"], [data-action="autostart"]');
        if (consoleButton) {
          try {
            if (consoleButton.dataset.action === 'autostart') await window.serverFileHub.openAutostart();
            else await window.serverFileHub.openConsole(consoleButton.dataset.directory);
          } catch (error) {
            notify(error.message.replace(/^.*Error: /, ''), 'error');
          }
          return;
        }
        if (event.target.closest('[data-action="github"]')) {
          try {
            await window.serverFileHub.openRepository();
          } catch {
            notify('Could not open the browser.', 'error');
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
