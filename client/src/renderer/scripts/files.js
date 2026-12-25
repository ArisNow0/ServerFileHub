(() => {
  const files = [
    { name: '.github', size: '--', modified: '2h ago', type: 'Folder', icon: 'folder', isDir: true },
    { name: 'src', size: '--', modified: '1d ago', type: 'Folder', icon: 'folder', isDir: true },
    { name: 'public', size: '--', modified: '3d ago', type: 'Folder', icon: 'folder', isDir: true },
    { name: 'package.json', size: '1.4 KB', modified: '5h ago', type: 'JSON file', icon: 'description', isDir: false },
    { name: 'server.js', size: '12.8 KB', modified: '1d ago', type: 'JavaScript file', icon: 'code', isDir: false },
    { name: 'config.env', size: '512 B', modified: '2w ago', type: 'Env file', icon: 'tune', isDir: false },
    { name: 'build.tar.gz', size: '45.2 MB', modified: '1mo ago', type: 'Archive', icon: 'folder_zip', isDir: false },
    { name: 'access.log', size: '4.1 MB', modified: 'Just now', type: 'Log file', icon: 'article', isDir: false }
  ];
  let selectedName = 'server.js';
  let searchQuery = '';

  function toast(message) {
    window.serverFileHubUI.notify(message);
  }

  function render() {
    const filtered = files.filter((file) => file.name.toLowerCase().includes(searchQuery.toLowerCase()));
    const tbody = document.getElementById('file-table-body');
    const grid = document.getElementById('grid-view');

    tbody.innerHTML = filtered.map((file) => {
      const selected = file.name === selectedName;
      const rowClass = selected
        ? 'bg-dark-primary-container/20 outline outline-1 outline-accent cursor-pointer'
        : 'transition-colors duration-state-change hover:bg-dark-surface-container-high cursor-pointer';
      const iconColor = file.isDir ? 'text-accent' : 'text-dark-on-surface-variant';
      return `<tr data-name="${file.name}" data-action="select-file" aria-selected="${selected}" class="${rowClass}">
        <td class="py-gutter-sm px-gutter-lg"><div class="flex items-center gap-gutter-md"><span class="material-symbols-outlined text-[18px] ${iconColor}">${file.icon}</span><span data-design-text-token="body-md" class="font-body text-body-md text-dark-on-surface">${file.name}</span></div></td>
        <td class="py-gutter-sm px-gutter-lg text-right"><span data-design-text-token="mono-sm" class="font-mono text-mono-sm text-dark-on-surface-variant tabular-nums">${file.size}</span></td>
        <td class="py-gutter-sm px-gutter-lg"><span data-design-text-token="body-sm" class="font-body text-body-sm text-dark-on-surface-variant">${file.modified}</span></td>
        <td class="py-gutter-sm px-gutter-lg"><span data-design-text-token="body-sm" class="font-body text-body-sm text-dark-on-surface-variant">${file.type}</span></td>
      </tr>`;
    }).join('');

    grid.innerHTML = filtered.map((file) => {
      const selected = file.name === selectedName;
      const cardClass = selected
        ? 'p-gutter-lg rounded-lg bg-dark-primary-container/20 border border-accent flex flex-col items-center gap-gutter-sm text-center cursor-pointer'
        : 'p-gutter-lg rounded-lg bg-dark-surface-container border border-dark-outline-variant flex flex-col items-center gap-gutter-sm text-center transition-colors duration-state-change hover:bg-dark-surface-container-high cursor-pointer';
      const iconColor = file.isDir ? 'text-accent' : 'text-dark-on-surface-variant';
      return `<div data-name="${file.name}" data-action="select-file" class="${cardClass}">
        <span class="material-symbols-outlined text-[36px] ${iconColor}">${file.icon}</span>
        <span data-design-text-token="body-md" class="font-body text-body-md text-dark-on-surface break-all">${file.name}</span>
        <span data-design-text-token="mono-sm" class="font-mono text-mono-sm text-dark-on-surface-variant tabular-nums">${file.size}</span>
      </div>`;
    }).join('');
    document.getElementById('status-count').textContent = `${filtered.length} demo items • ${selectedName} selected`;
  }

  function setView(mode) {
    const list = mode === 'list';
    document.getElementById('list-view').hidden = !list;
    document.getElementById('grid-view').hidden = list;
    document.getElementById('btn-list-view').classList.toggle('bg-dark-surface-container-high', list);
    document.getElementById('btn-list-view').classList.toggle('text-dark-on-surface', list);
    document.getElementById('btn-grid-view').classList.toggle('bg-dark-surface-container-high', !list);
    document.getElementById('btn-grid-view').classList.toggle('text-dark-on-surface', !list);
  }

  function closeContextMenu() {
    document.getElementById('context-menu').hidden = true;
  }

  function openContextMenu(event, element) {
    const menu = document.getElementById('context-menu');
    menu.style.left = `${Math.min(event.clientX, window.innerWidth - 210)}px`;
    menu.style.top = `${Math.min(event.clientY, window.innerHeight - 250)}px`;
    menu.hidden = false;
    selectedName = element.dataset.name;
    render();
  }

  document.addEventListener('click', (event) => {
    const action = event.target.closest('[data-action]');
    if (action) {
      switch (action.dataset.action) {
        case 'settings':
          toast('Settings are not part of this stage.');
          break;
        case 'navigate-path':
          toast('Breadcrumb navigation is a visual demo only.');
          break;
        case 'refresh':
        case 'upload':
          toast('This demo page is not connected to file operations.');
          break;
        case 'view':
          setView(action.dataset.view);
          break;
        case 'new-folder':
          document.getElementById('new-folder-modal').hidden = false;
          document.getElementById('new-folder-input').focus();
          break;
        case 'close-folder':
          document.getElementById('new-folder-modal').hidden = true;
          break;
        case 'create-folder':
          document.getElementById('new-folder-modal').hidden = true;
          toast('Folder creation is not implemented in this stage.');
          break;
        case 'select-file': {
          selectedName = action.dataset.name;
          closeContextMenu();
          render();
          break;
        }
        case 'context':
          closeContextMenu();
          toast(`${action.dataset.command} is not implemented in this stage.`);
          break;
        default:
          break;
      }
    }
    if (!event.target.closest('#context-menu') && !event.target.closest('[data-action="select-file"]')) closeContextMenu();
  });

  document.addEventListener('dblclick', (event) => {
    const element = event.target.closest('[data-action="select-file"]');
    if (!element) return;
    const file = files.find((item) => item.name === element.dataset.name);
    if (file?.isDir) toast('Opening folders requires the file API stage.');
    else toast('File preview is not implemented in this stage.');
  });

  document.addEventListener('contextmenu', (event) => {
    const element = event.target.closest('[data-action="select-file"]');
    if (!element) return;
    event.preventDefault();
    openContextMenu(event, element);
  });

  document.getElementById('file-search').addEventListener('input', (event) => {
    searchQuery = event.target.value;
    render();
  });

  window.serverFileHubUI.initPage('files').then(({ active }) => {
    if (active) render();
  }).catch(() => toast('Could not verify the active connection.'));
})();
