(() => {
  const { t } = window.serverFileHubI18n;
  const addressInput = document.getElementById('inp-address');
  const portInput = document.getElementById('inp-port');
  const tokenInput = document.getElementById('inp-token');
  const connectButton = document.getElementById('connect-btn');
  const statusBanner = document.getElementById('status-banner');
  const statusDot = document.getElementById('status-dot');
  const statusText = document.getElementById('status-text');
  const savedList = document.getElementById('saved-servers-list');
  const savedEmpty = document.getElementById('saved-servers-empty');
  const savedTemplate = document.getElementById('saved-server-template');
  let selectedServerId = null;

  const states = {
    disconnected: { message: 'Disconnected — enter server address and API Token', color: 'dark-outline', border: 'dark-outline-variant' },
    connecting: { message: 'Connecting to server...', color: 'accent animate-pulse', border: 'accent/50' },
    connected: { message: 'Connected', color: 'success', border: 'success/50' },
    auth_error: { message: 'Authentication Error — check the API Token', color: 'danger', border: 'danger/60' },
    connection_error: { message: 'Connection Error — server unavailable or address is invalid', color: 'warning', border: 'warning/60' }
  };

  const savedLabels = {
    disconnected: 'Disconnected', connecting: 'Connecting…', connected: 'Connected',
    auth_error: 'Authentication error', connection_error: 'Connection error'
  };

  function updateSavedStatus(state, serverUrl) {
    for (const button of savedList.querySelectorAll('[data-connection-id]')) {
      const selected = selectedServerId
        ? button.dataset.connectionId === selectedServerId
        : serverUrl && button.querySelector('[data-saved-url]').textContent === serverUrl;
      const status = selected ? state : 'disconnected';
      button.disabled = state === 'connecting';
      button.nextElementSibling.disabled = button.disabled;
      button.querySelector('[data-saved-status]').textContent = t(savedLabels[status]);
      button.querySelector('[data-saved-dot]').className = `w-2 h-2 rounded-full bg-${states[status].color}`;
    }
  }

  function setStatus(state, message) {
    const config = states[state] || states.connection_error;
    statusBanner.className = `p-gutter-md rounded-md bg-dark-surface-container border border-${config.border} flex items-center justify-between gap-gutter-md`;
    statusDot.className = `w-2.5 h-2.5 rounded-full bg-${config.color}`;
    statusText.textContent = t(message || config.message);
    document.getElementById('open-files-link').hidden = state !== 'connected';
    connectButton.disabled = state === 'connecting';
    connectButton.dataset.action = state === 'connected' ? 'disconnect' : 'connect';
    connectButton.querySelector('span').textContent = t(state === 'connected' ? 'Disconnect' : state === 'connecting' ? 'Connecting...' : 'Connect');
    updateSavedStatus(state, window.serverFileHubUI.getState().serverUrl);
  }

  function buildServerUrl() {
    const host = addressInput.value.trim();
    const port = Number(portInput.value);
    if (!host || /[/?#@\s]/.test(host) || /^https?:\/\//i.test(host)) {
      throw new Error('Enter a server hostname or IP address without a URL path.');
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('Enter a valid port between 1 and 65535.');
    }
    const formattedHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
    try {
      const protocol = addressInput.dataset.protocol === 'https:' ? 'https:' : 'http:';
      const url = new URL(`${protocol}//${formattedHost}:${port}`);
      if (url.username || url.password || url.pathname !== '/' || url.port !== String(port)) throw new Error();
      return url.origin;
    } catch {
      throw new Error('Enter a valid server address.');
    }
  }

  function showServerInfo(info) {
    const section = document.getElementById('server-info');
    document.getElementById('server-api-version').textContent = info.version || '—';
    document.getElementById('server-node-version').textContent = info.nodeVersion || '—';
    document.getElementById('server-platform').textContent = `${info.platform || '—'} (${info.architecture || '—'})`;
    const count = Math.floor(Number(info.uptimeSeconds || info.uptime) || 0);
    document.getElementById('server-uptime').textContent = t('{count} seconds', { count });
    section.hidden = false;
  }

  async function renderSavedConnections() {
    const connections = await window.serverFileHub.getSavedConnections();
    savedList.replaceChildren();
    savedEmpty.hidden = connections.length > 0;
    for (const connection of connections) {
      const row = savedTemplate.content.firstElementChild.cloneNode(true);
      const button = row.querySelector('[data-action="connect-saved"]');
      button.querySelector('[data-saved-name]').textContent = connection.name;
      button.querySelector('[data-saved-url]').textContent = connection.url;
      button.dataset.connectionId = connection.id;
      savedList.append(row);
    }
    const state = window.serverFileHubUI.getState();
    updateSavedStatus(state.connectionStatus, state.serverUrl);
  }

  async function connect(config) {
    selectedServerId = config.id || null;
    setStatus('connecting');
    document.getElementById('server-info').hidden = true;
    try {
      const result = await config.action();
      showServerInfo(result.info);
      try {
        await renderSavedConnections();
      } catch {
        window.serverFileHubUI.notify('Connected, but saved connections could not be refreshed.', 'warning');
      }
      if (!config.saved) tokenInput.value = '';
      if (result.warning) window.serverFileHubUI.notify(result.warning, 'warning');
      else window.serverFileHubUI.notify('Connection verified successfully.', 'success');
      await window.serverFileHubUI.navigate('files');
    } catch (error) {
      let currentStatus;
      try {
        currentStatus = await window.serverFileHub.getAppState();
      } catch {
        currentStatus = null;
      }
      if (currentStatus?.connectionStatus === 'connected') {
        setStatus('connected', currentStatus.lastConnectionError || 'Connected, but the connection could not be saved.');
      } else {
        const state = currentStatus?.connectionStatus === 'auth_error' ? 'auth_error' : 'connection_error';
        setStatus(state, currentStatus?.lastConnectionError || error.message || states[state].message);
      }
      if (!currentStatus?.lastConnectionError) {
        window.serverFileHubUI.notify(error.message || 'Unable to connect to the server.', 'error');
      }
    }
  }

  document.addEventListener('click', async (event) => {
    if (!(event.target instanceof Element)) return;
    const action = event.target.closest('[data-action]');
    if (!action) return;

    if (action.dataset.action === 'toggle-token') {
      tokenInput.type = tokenInput.type === 'password' ? 'text' : 'password';
      document.getElementById('token-eye').textContent = tokenInput.type === 'password' ? 'visibility' : 'visibility_off';
    } else if (action.dataset.action === 'disconnect' && !connectButton.disabled) {
      try {
        await window.serverFileHub.disconnect();
        tokenInput.value = '';
        document.getElementById('server-info').hidden = true;
        window.serverFileHubUI.notify('Disconnected from the server.', 'info');
      } catch {
        window.serverFileHubUI.notify('Could not disconnect cleanly.', 'error');
      }
    } else if (action.dataset.action === 'connect' && !connectButton.disabled) {
      let url;
      try {
        url = buildServerUrl();
      } catch (error) {
        setStatus('connection_error', error.message);
        return;
      }
      const token = tokenInput.value;
      if (!token.trim()) {
        setStatus('auth_error', 'Enter the API Token to connect.');
        return;
      }
      const save = document.getElementById('save-connection').checked;
      await connect({
        saved: false,
        action: () => window.serverFileHub.connect({
          url,
          token,
          save,
          name: new URL(url).host
        })
      });
    } else if (action.dataset.action === 'delete-saved' && !action.disabled) {
      const row = action.parentElement;
      const button = row.querySelector('[data-connection-id]');
      const id = button.dataset.connectionId;
      const url = button.querySelector('[data-saved-url]').textContent;
      if (!window.confirm(t('Delete {url} from saved servers and remove its saved API token?', { url }))) return;
      action.disabled = button.disabled = true;
      try {
        await window.serverFileHub.deleteConnection(id);
        if (selectedServerId === id) selectedServerId = null;
        row.remove();
        savedEmpty.hidden = savedList.childElementCount > 0;
        window.serverFileHubUI.notify('Saved server deleted.', 'success');
      } catch {
        action.disabled = button.disabled = false;
        window.serverFileHubUI.notify('Could not delete the saved server.', 'error');
      }
    } else if (action.dataset.action === 'connect-saved' && !connectButton.disabled) {
      const id = action.dataset.connectionId;
      try {
        const savedUrl = new URL(action.querySelector('[data-saved-url]').textContent);
        addressInput.value = savedUrl.hostname.replace(/^\[|\]$/g, '');
        addressInput.dataset.protocol = savedUrl.protocol;
        portInput.value = savedUrl.port || (savedUrl.protocol === 'https:' ? '443' : '80');
      } catch {
        window.serverFileHubUI.notify('Saved server address is invalid.', 'error');
        return;
      }
      await connect({ id, saved: true, action: () => window.serverFileHub.connectSaved(id) });
    }
  });

  let lastReportedError = null;
  window.serverFileHubUI.subscribeState((state) => {
    setStatus(state.connectionStatus, state.lastConnectionError);
    if (state.serverInfo) showServerInfo(state.serverInfo);
    else document.getElementById('server-info').hidden = true;
    if (state.serverUrl && !addressInput.value) {
      try {
        const serverUrl = new URL(state.serverUrl);
        addressInput.value = serverUrl.hostname.replace(/^\[|\]$/g, '');
        addressInput.dataset.protocol = serverUrl.protocol;
        portInput.value = serverUrl.port || (serverUrl.protocol === 'https:' ? '443' : '80');
      } catch {
        window.serverFileHubUI.notify('The previous server address is invalid.', 'warning');
      }
    }
    if (state.lastConnectionError && state.lastConnectionError !== lastReportedError) {
      const type = state.connectionStatus === 'connected' ? 'warning' : 'error';
      window.serverFileHubUI.notify(state.lastConnectionError, type);
      lastReportedError = state.lastConnectionError;
    } else if (!state.lastConnectionError) {
      lastReportedError = null;
    }
  });

  window.serverFileHubUI.initPage('connection').then(() => renderSavedConnections()).catch(() => {
    window.serverFileHubUI.notify('Could not load saved connections.', 'error');
  });
})();
