(() => {
  const pages = Object.freeze({
    connection: 'serverfilehub_connection.html',
    files: 'serverfilehub_files.html',
    transfers: 'serverfilehub_transfers.html',
    overview: 'serverfilehub_server_overview.html'
  });

  let navigationPending = false;
  let noticeTimer;

  function navigate(page) {
    const file = pages[page];
    if (!file) return;
    window.location.assign(file);
  }

  async function initPage(page) {
    const pageFile = pages[page];
    if (!pageFile) throw new Error('Unknown renderer page.');

    let status;
    try {
      status = await window.serverFileHub.getConnectionStatus();
    } catch {
      status = { state: 'disconnected', message: 'Connection status is unavailable.' };
    }

    if (page !== 'connection' && status.state !== 'connected') {
      window.location.replace(pages.connection);
      return { status, active: false };
    }

    const serverUrl = status.baseUrl ? new URL(status.baseUrl) : null;
    for (const element of document.querySelectorAll('[data-connection-name]')) {
      element.textContent = serverUrl ? serverUrl.host : 'No active connection';
    }
    for (const element of document.querySelectorAll('[data-connection-address]')) {
      element.textContent = serverUrl ? serverUrl.origin : '';
    }
    for (const element of document.querySelectorAll('[data-connection-state]')) {
      element.textContent = status.state === 'connected' ? 'Connected' : 'Disconnected';
      const indicator = element.closest('[data-connection-status]')?.querySelector('[data-connection-dot]');
      if (indicator) indicator.className = `w-2 h-2 rounded-full ${status.state === 'connected' ? 'bg-success' : 'bg-dark-outline'}`;
    }

    document.addEventListener('click', async (event) => {
      const link = event.target.closest('a[data-route]');
      if (!link || navigationPending) return;
      const targetPage = link.dataset.route;
      if (!pages[targetPage]) return;

      event.preventDefault();
      navigationPending = true;
      try {
        if (targetPage !== 'connection') {
          const latestStatus = await window.serverFileHub.getConnectionStatus();
          if (latestStatus.state !== 'connected') {
            navigate('connection');
            return;
          }
        }
        navigate(targetPage);
      } catch {
        navigate('connection');
      }
    });

    return { status, active: true };
  }

  function notify(message) {
    let notice = document.getElementById('serverfilehub-notice');
    if (!notice) {
      notice = document.createElement('div');
      notice.id = 'serverfilehub-notice';
      notice.className = 'fixed bottom-12 right-6 z-50 px-gutter-lg py-gutter-sm rounded-md bg-dark-surface-container-high border border-dark-outline-variant text-dark-on-surface shadow-lg';
      notice.setAttribute('role', 'status');
      notice.setAttribute('aria-live', 'polite');
      document.body.append(notice);
    }
    notice.textContent = message;
    notice.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { notice.hidden = true; }, 3200);
  }

  window.serverFileHubUI = Object.freeze({ initPage, notify, navigate });
})();
