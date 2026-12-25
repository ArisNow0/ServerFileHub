(() => {
  document.addEventListener('click', (event) => {
    if (event.target.closest('[data-action="refresh-metrics"]')) {
      window.serverFileHubUI.notify('Demo telemetry is not connected to server monitoring.');
    }
  });

  window.serverFileHubUI.initPage('overview').catch(() => {
    window.serverFileHubUI.notify('Could not verify the active connection.');
  });
})();
