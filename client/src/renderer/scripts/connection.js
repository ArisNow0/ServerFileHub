(() => {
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

  const states = {
    disconnected: { message: 'Disconnected — enter server address and API Token', color: 'dark-outline', border: 'dark-outline-variant' },
    connecting: { message: 'Connecting to server...', color: 'accent animate-pulse', border: 'accent/50' },
    connected: { message: 'Connected', color: 'success', border: 'success/50' },
    'authentication-error': { message: 'Authentication Error — check the API Token', color: 'danger', border: 'danger/60' },
    'connection-error': { message: 'Connection Error — server unavailable or address is invalid', color: 'warning', border: 'warning/60' }
  };

  function setStatus(state, message) {
    const config = states[state] || states['connection-error'];
    statusBanner.className = `p-gutter-md rounded-md bg-dark-surface-container border border-${config.border} flex items-center justify-between gap-gutter-md`;
    statusDot.className = `w-2.5 h-2.5 rounded-full bg-${config.color}`;
    statusText.textContent = message || config.message;
    document.getElementById('open-files-link').hidden = state !== 'connected';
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
      const url = new URL(`http://${formattedHost}:${port}`);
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
    document.getElementById('server-uptime').textContent = `${Math.floor(Number(info.uptimeSeconds || info.uptime) || 0)} seconds`;
    section.hidden = false;
  }

  async function renderSavedConnections() {
    const connections = await window.serverFileHub.getSavedConnections();
    savedList.replaceChildren();
    savedEmpty.hidden = connections.length > 0;
    for (const connection of connections) {
      const button = savedTemplate.content.firstElementChild.cloneNode(true);
      button.querySelector('[data-saved-name]').textContent = connection.name;
      button.querySelector('[data-saved-url]').textContent = connection.url;
      button.dataset.connectionId = connection.id;
      savedList.append(button);
    }
  }

  async function connect(config) {
    connectButton.disabled = true;
    connectButton.querySelector('span').textContent = 'Connecting...';
    setStatus('connecting');
    document.getElementById('server-info').hidden = true;
    try {
      const result = await config.action();
      setStatus('connected', `Connected to ${result.status.baseUrl}`);
      showServerInfo(result.info);
      await renderSavedConnections();
      if (!config.saved) tokenInput.value = '';
      window.serverFileHubUI.notify('Connected successfully. Opening Files...');
      window.setTimeout(() => window.serverFileHubUI.navigate('files'), 500);
    } catch (error) {
      let currentStatus;
      try {
        currentStatus = await window.serverFileHub.getConnectionStatus();
      } catch {
        currentStatus = null;
      }
      if (currentStatus?.state === 'connected') {
        setStatus('connected', currentStatus.storageError
          ? 'Connected, but secure storage is unavailable; this connection was not saved.'
          : 'Connected, but the connection could not be saved.');
      } else {
        const state = error.kind === 'authentication' || currentStatus?.state === 'authentication-error'
          ? 'authentication-error'
          : 'connection-error';
        setStatus(state, currentStatus?.storageError
          ? 'Saved API Token is unavailable. Enter it again to reconnect.'
          : error.message || states[state].message);
      }
      window.serverFileHubUI.notify(currentStatus?.storageError
        ? 'Secure storage is unavailable. The saved token was not loaded.'
        : error.message || 'Unable to connect to the server.');
    } finally {
      connectButton.disabled = false;
      connectButton.querySelector('span').textContent = 'Connect';
    }
  }

  document.addEventListener('click', async (event) => {
    const action = event.target.closest('[data-action]');
    if (!action) return;

    if (action.dataset.action === 'toggle-token') {
      tokenInput.type = tokenInput.type === 'password' ? 'text' : 'password';
      document.getElementById('token-eye').textContent = tokenInput.type === 'password' ? 'visibility' : 'visibility_off';
    } else if (action.dataset.action === 'connect' && !connectButton.disabled) {
      let url;
      try {
        url = buildServerUrl();
      } catch (error) {
        setStatus('connection-error', error.message);
        return;
      }
      const token = tokenInput.value;
      if (!token.trim()) {
        setStatus('authentication-error', 'Enter the API Token to connect.');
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
    } else if (action.dataset.connectionId) {
      const id = action.dataset.connectionId;
      let saved;
      try {
        saved = await window.serverFileHub.getSavedConnections();
      } catch {
        window.serverFileHubUI.notify('Could not load saved connection settings.');
        return;
      }
      const connection = saved.find((item) => item.id === id);
      if (connection) {
        addressInput.value = new URL(connection.url).hostname.replace(/^\[|\]$/g, '');
        portInput.value = new URL(connection.url).port || (new URL(connection.url).protocol === 'https:' ? '443' : '80');
      }
      await connect({ saved: true, action: () => window.serverFileHub.connectSaved(id) });
    } else if (action.dataset.action === 'preview-state') {
      const previewMap = {
        disconnected: 'disconnected',
        connecting: 'connecting',
        connected: 'connected',
        'auth-error': 'authentication-error',
        'conn-error': 'connection-error'
      };
      const preview = previewMap[action.dataset.state];
      if (preview) setStatus(preview, `Demo preview: ${states[preview].message}`);
    }
  });

  window.serverFileHubUI.initPage('connection').then(({ status }) => {
    if (status.state === 'connected') {
      setStatus('connected', `Connected to ${status.baseUrl}`);
      if (status.serverInfo) showServerInfo(status.serverInfo);
    }
    return renderSavedConnections();
  }).catch(() => {
    window.serverFileHubUI.notify('Could not load saved connections.');
  });
})();
