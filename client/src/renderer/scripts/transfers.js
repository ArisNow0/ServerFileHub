(() => {
  let transfers = [
    { id: 1, name: 'database_backup_2026.tar.gz', dir: 'upload', path: '/var/backups/', size: '4.2 GB / 8.0 GB', speed: '118.4 MB/s', progress: 52, eta: '00:34 left', status: 'active' },
    { id: 2, name: 'ubuntu-24.04-live-server.iso', dir: 'download', path: 'C:\\Users\\Admin\\Downloads\\', size: '1.9 GB / 2.6 GB', speed: '86.1 MB/s', progress: 73, eta: '00:09 left', status: 'active' },
    { id: 3, name: 'build.tar.gz', dir: 'upload', path: '/var/www/serverfilehub/', size: '45.2 MB', speed: '--', progress: 100, eta: 'Completed 2m ago', status: 'completed' },
    { id: 4, name: 'nginx.conf', dir: 'download', path: 'C:\\Users\\Admin\\Desktop\\', size: '4.8 KB', speed: '--', progress: 100, eta: 'Completed 14m ago', status: 'completed' },
    { id: 5, name: 'media_archive.zip', dir: 'upload', path: '/mnt/data/media/', size: '1.1 GB / 3.4 GB', speed: '0 B/s', progress: 32, eta: 'Permission denied on /mnt/data/media', status: 'error' }
  ];
  let currentFilter = 'all';

  function renderTransfers() {
    const container = document.getElementById('transfers-list');
    const items = transfers.filter((transfer) => currentFilter === 'all' || transfer.status === currentFilter);
    for (const tab of document.querySelectorAll('.filter-tab')) {
      const filter = tab.dataset.filter;
      const label = filter === 'error' ? 'Errors' : `${filter[0].toUpperCase()}${filter.slice(1)}`;
      const count = transfers.filter((transfer) => filter === 'all' || transfer.status === filter).length;
      tab.textContent = `${label} (${count})`;
    }

    if (!items.length) {
      container.innerHTML = '<div class="p-section rounded-lg border border-dark-outline-variant bg-dark-surface-container-low text-center"><p data-design-text-token="body-md" class="font-body text-body-md text-dark-on-surface-variant">No demo transfers match this filter.</p></div>';
      return;
    }

    container.innerHTML = items.map((transfer) => {
      const icon = transfer.dir === 'upload' ? 'arrow_upward' : 'arrow_downward';
      const statusColor = transfer.status === 'active' ? 'text-accent' : (transfer.status === 'completed' ? 'text-success' : 'text-danger');
      const barColor = transfer.status === 'error' ? 'bg-danger' : (transfer.status === 'completed' ? 'bg-success' : 'bg-accent');
      let action = '<span class="material-symbols-outlined text-[20px] text-success">check_circle</span>';
      if (transfer.status === 'active') {
        action = `<button type="button" data-transfer-action="cancel" data-id="${transfer.id}" aria-label="Cancel demo transfer" class="w-8 h-8 rounded-md bg-dark-surface-container border border-dark-outline-variant text-dark-on-surface-variant hover:text-danger hover:border-danger flex items-center justify-center"><span class="material-symbols-outlined text-[16px]">close</span></button>`;
      } else if (transfer.status === 'error') {
        action = `<button type="button" data-transfer-action="retry" data-id="${transfer.id}" class="px-gutter-md py-gutter-xs rounded-md bg-dark-surface-container border border-dark-outline-variant text-dark-on-surface font-label text-label-sm hover:bg-dark-surface-container-high">Retry demo</button>`;
      }

      return `<div class="p-gutter-lg rounded-lg bg-dark-surface-container-low border border-dark-outline-variant flex items-center justify-between gap-gutter-xl">
        <div class="flex items-center gap-gutter-md min-w-0 flex-1">
          <div class="w-9 h-9 rounded-md bg-dark-surface-container border border-dark-outline-variant flex items-center justify-center ${statusColor} shrink-0"><span class="material-symbols-outlined text-[18px]">${icon}</span></div>
          <div class="flex flex-col gap-gutter-xs min-w-0 flex-1">
            <div class="flex items-center justify-between gap-gutter-md"><span data-design-text-token="title-md" class="font-title text-title-md text-dark-on-surface truncate">${transfer.name}</span><span data-design-text-token="mono-sm" class="font-mono text-mono-sm text-dark-on-surface-variant tabular-nums shrink-0">${transfer.size}</span></div>
            <div class="w-full h-1.5 rounded-full bg-dark-surface-container overflow-hidden"><div class="h-full ${barColor}" style="width: ${transfer.progress}%"></div></div>
            <div class="flex items-center justify-between gap-gutter-md"><span data-design-text-token="mono-sm" class="font-mono text-mono-sm text-dark-on-surface-variant truncate">${transfer.path}</span><span data-design-text-token="body-sm" class="font-body text-body-sm ${transfer.status === 'error' ? 'text-danger' : 'text-dark-on-surface-variant'} tabular-nums shrink-0">${transfer.status === 'active' ? `${transfer.speed} • ${transfer.eta}` : transfer.eta}</span></div>
          </div>
        </div>
        <div class="shrink-0">${action}</div>
      </div>`;
    }).join('');
  }

  document.addEventListener('click', (event) => {
    const tab = event.target.closest('[data-filter]');
    if (tab) {
      currentFilter = tab.dataset.filter;
      document.querySelectorAll('.filter-tab').forEach((button) => {
        const selected = button === tab;
        button.classList.toggle('bg-dark-surface-container-high', selected);
        button.classList.toggle('text-dark-on-surface', selected);
        button.classList.toggle('text-dark-on-surface-variant', !selected);
      });
      renderTransfers();
      return;
    }

    const action = event.target.closest('[data-transfer-action]');
    if (action) {
      const transfer = transfers.find((item) => item.id === Number(action.dataset.id));
      if (action.dataset.transferAction === 'cancel') transfers = transfers.filter((item) => item !== transfer);
      if (action.dataset.transferAction === 'retry' && transfer) {
        transfer.status = 'active';
        transfer.speed = '—';
        transfer.eta = 'Demo retry — no transfer started';
      }
      renderTransfers();
      window.serverFileHubUI.notify('Updated demo transfer data only; no server transfer was made.');
      return;
    }

    if (event.target.closest('[data-action="clear-completed"]')) {
      transfers = transfers.filter((transfer) => transfer.status !== 'completed');
      renderTransfers();
      window.serverFileHubUI.notify('Cleared completed demo entries only.');
    }
  });

  window.serverFileHubUI.initPage('transfers').then(({ active }) => {
    if (active) renderTransfers();
  }).catch(() => window.serverFileHubUI.notify('Could not verify the active connection.'));
})();
