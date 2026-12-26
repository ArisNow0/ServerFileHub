(() => {
  const notAvailable = 'Not available';
  const refreshButton = document.querySelector('[data-action="refresh-server-info"]');
  const refreshStatus = document.getElementById('overview-refresh-status');
  let refreshPending = false;

  function setValue(id, value) {
    const element = document.getElementById(id);
    if (element) element.textContent = typeof value === 'string' && value.trim()
      ? value
      : notAvailable;
  }

  function formatUptime(info) {
    const value = Number.isFinite(info?.uptimeSeconds)
      ? info.uptimeSeconds
      : info?.uptime;
    if (!Number.isFinite(value) || value < 0) return `Uptime: ${notAvailable}`;
    const totalMinutes = Math.floor(value / 60);
    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    const minutes = totalMinutes % 60;
    return `Uptime: ${days}d ${hours}h ${minutes}m`;
  }

  function renderInfo(info) {
    const current = info && typeof info === 'object' && !Array.isArray(info) ? info : {};
    const architecture = typeof current.architecture === 'string'
      && current.architecture.trim()
      ? current.architecture
      : notAvailable;
    setValue('overview-uptime', formatUptime(current));
    setValue('overview-version', current.version);
    setValue('overview-node-version', current.nodeVersion);
    setValue('overview-platform', current.platform);
    setValue('overview-architecture', architecture);
    setValue('overview-root-dir', current.rootDir);
    setValue('cpu-architecture', architecture);
    setValue(
      'cpu-summary',
      architecture === notAvailable
        ? `CPU model and core count: ${notAvailable}`
        : `CPU model and core count: ${notAvailable} • Architecture: ${architecture}`
    );
  }

  function markUpdated() {
    refreshStatus.textContent = `Updated ${new Intl.DateTimeFormat(undefined, {
      timeStyle: 'short'
    }).format(new Date())} • Auto-refresh: 15 seconds`;
  }

  async function refreshInfo() {
    if (refreshPending || window.serverFileHubUI.getState().connectionStatus !== 'connected') return;
    refreshPending = true;
    refreshButton.disabled = true;
    refreshStatus.textContent = 'Refreshing server information…';
    try {
      const info = await window.serverFileHub.refreshServerInfo();
      renderInfo(info);
      markUpdated();
    } catch (error) {
      refreshStatus.textContent = 'Refresh failed • showing last received data';
      window.serverFileHubUI.notify(
        error.message || 'Could not refresh server information.',
        'error'
      );
    } finally {
      refreshPending = false;
      refreshButton.disabled = false;
    }
  }

  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)
        || !event.target.closest('[data-action="refresh-server-info"]')) return;
    void refreshInfo();
  });

  window.serverFileHubUI.initPage('overview').then(({ active }) => {
    if (!active) return;
    window.serverFileHubUI.subscribeState((state) => {
      if (state.connectionStatus !== 'connected') {
        renderInfo(null);
        refreshStatus.textContent = 'Server is disconnected.';
        return;
      }
      renderInfo(state.serverInfo);
      markUpdated();
    });
    void refreshInfo();
  }).catch(() => {
    window.serverFileHubUI.notify('Could not verify the active connection.', 'error');
  });
})();
