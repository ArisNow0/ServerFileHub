const form = document.querySelector('#connectionForm');
const serverUrl = document.querySelector('#serverUrl');
const connectionName = document.querySelector('#connectionName');
const apiToken = document.querySelector('#apiToken');
const saveConnection = document.querySelector('#saveConnection');
const connectButton = document.querySelector('#connectButton');
const disconnectButton = document.querySelector('#disconnectButton');
const statusIndicator = document.querySelector('#statusIndicator');
const statusText = document.querySelector('#statusText');
const errorArea = document.querySelector('#errorArea');
const serverInfo = document.querySelector('#serverInfo');
const savedBlock = document.querySelector('#savedBlock');
const savedConnections = document.querySelector('#savedConnections');
const deleteSaved = document.querySelector('#deleteSaved');

function setStatus(state, message) {
  statusIndicator.className = 'status-dot';
  if (state === 'connected') statusIndicator.classList.add('connected');
  else if (state === 'connecting') statusIndicator.classList.add('connecting');
  else if (state.includes('error')) statusIndicator.classList.add('error');
  statusText.textContent = ({ disconnected: 'Disconnected', connecting: 'Connecting' })[state] || message || state;
  const connecting = state === 'connecting';
  connectButton.disabled = connecting;
  if (state === 'connected') {
    disconnectButton.hidden = false;
  } else if (state !== 'connecting') {
    disconnectButton.hidden = true;
  }
}

function showError(error) {
  const message = error?.message || 'Произошла ошибка подключения.';
  errorArea.textContent = message;
  errorArea.hidden = false;
}

function clearError() {
  errorArea.hidden = true;
  errorArea.textContent = '';
}

function formatUptime(seconds) {
  const value = Number(seconds) || 0;
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  const rest = Math.floor(value % 60);
  return `${hours}ч ${minutes}м ${rest}с`;
}

function showServerInfo(baseUrl, info) {
  serverInfo.hidden = false;
  document.querySelector('#infoAddress').textContent = baseUrl;
  document.querySelector('#infoVersion').textContent = info.version || '—';
  document.querySelector('#infoNode').textContent = info.nodeVersion || '—';
  document.querySelector('#infoPlatform').textContent = info.platform || '—';
  document.querySelector('#infoUptime').textContent = formatUptime(info.uptimeSeconds);
}

async function refreshSavedConnections() {
  const saved = await window.serverFileHub.getSavedConnections();
  savedConnections.replaceChildren(new Option('Выберите подключение', ''));
  for (const connection of saved) {
    savedConnections.add(new Option(connection.name, connection.id));
  }
  savedBlock.hidden = saved.length === 0;
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (connectButton.disabled) return;
  clearError();
  setStatus('connecting', 'Подключение...');

  try {
    const result = await window.serverFileHub.connect({
      url: serverUrl.value,
      token: apiToken.value,
      name: connectionName.value,
      save: saveConnection.checked
    });
    setStatus('connected', 'Connected');
    showServerInfo(result.status.baseUrl, result.info);
    apiToken.value = '';
    await refreshSavedConnections();
  } catch (error) {
    const kind = error?.kind;
    if (kind === 'authentication') setStatus('authentication-error', 'Authentication Error');
    else setStatus('connection-error', 'Connection Error');
    showError(error);
  }
});

disconnectButton.addEventListener('click', async () => {
  clearError();
  serverInfo.hidden = true;
  const status = await window.serverFileHub.disconnect();
  setStatus(status.state, status.message);
});

savedConnections.addEventListener('change', async () => {
  if (!savedConnections.value) return;
  clearError();
  setStatus('connecting', 'Подключение...');
  try {
    const result = await window.serverFileHub.connectSaved(savedConnections.value);
    setStatus('connected', 'Connected');
    showServerInfo(result.status.baseUrl, result.info);
  } catch (error) {
    setStatus(error?.kind === 'authentication' ? 'authentication-error' : 'connection-error', 'Connection Error');
    showError(error);
  }
});

deleteSaved.addEventListener('click', async () => {
  if (!savedConnections.value) return;
  clearError();
  try {
    await window.serverFileHub.deleteConnection(savedConnections.value);
    await refreshSavedConnections();
  } catch (error) {
    showError(error);
  }
});

(async () => {
  const status = await window.serverFileHub.getConnectionStatus();
  setStatus(status.state, status.message);
  await refreshSavedConnections();
})();
