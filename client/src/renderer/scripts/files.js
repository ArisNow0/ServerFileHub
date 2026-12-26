(() => {
  const model = window.serverFileHubFileModel;
  if (!model) {
    window.serverFileHubUI.notify('The file browser could not be initialized.', 'error');
    return;
  }

  const state = {
    currentPath: '/',
    items: [],
    query: '',
    sortKey: 'name',
    sortDirection: 'asc',
    view: 'list',
    selection: new Set(),
    anchorName: null,
    pendingPath: null,
    requestId: 0,
    inFlight: new Map(),
    modalOperation: null,
    operationPending: false,
    refreshedUploadIds: new Set()
  };
  const sortLabels = {
    name: 'Name',
    size: 'Size',
    modifiedAt: 'Modified',
    type: 'Type'
  };
  let renderVersion = 0;

  function visibleItems() {
    return model.sortItems(
      model.searchItems(state.items, state.query),
      state.sortKey,
      state.sortDirection
    );
  }

  function createIcon(name, color, sizeClass) {
    const icon = document.createElement('span');
    icon.className = `material-symbols-outlined ${sizeClass} ${color}`;
    icon.textContent = name;
    icon.setAttribute('aria-hidden', 'true');
    return icon;
  }

  function setItemSelectionAppearance(element, item, grid) {
    const selected = state.selection.has(item.name);
    element.setAttribute('aria-selected', String(selected));
    if (grid) {
      element.className = selected
        ? 'p-gutter-lg rounded-lg bg-dark-primary-container/20 border border-accent flex flex-col items-center gap-gutter-sm text-center cursor-pointer'
        : 'p-gutter-lg rounded-lg bg-dark-surface-container border border-dark-outline-variant flex flex-col items-center gap-gutter-sm text-center transition-colors duration-state-change hover:bg-dark-surface-container-high cursor-pointer';
    } else {
      element.className = selected
        ? 'bg-dark-primary-container/20 outline outline-1 outline-accent cursor-pointer'
        : 'transition-colors duration-state-change hover:bg-dark-surface-container-high cursor-pointer';
    }
  }

  function createFileElement(item, grid) {
    const element = document.createElement(grid ? 'div' : 'tr');
    element.dataset.name = item.name;
    element.dataset.action = 'select-file';
    element.tabIndex = 0;
    setItemSelectionAppearance(element, item, grid);

    const iconColor = item.type === 'directory' ? 'text-accent' : 'text-dark-on-surface-variant';
    if (grid) {
      element.append(createIcon(model.iconFor(item), iconColor, 'text-[36px]'));

      const name = document.createElement('span');
      name.dataset.designTextToken = 'body-md';
      name.className = 'font-body text-body-md text-dark-on-surface break-all';
      name.textContent = item.name;
      element.append(name);

      const size = document.createElement('span');
      size.dataset.designTextToken = 'mono-sm';
      size.className = 'font-mono text-mono-sm text-dark-on-surface-variant tabular-nums';
      size.textContent = item.type === 'directory' ? '—' : model.formatSize(item.size);
      element.append(size);
      return element;
    }

    const nameCell = document.createElement('td');
    nameCell.className = 'py-gutter-sm px-gutter-lg';
    const nameContent = document.createElement('div');
    nameContent.className = 'flex items-center gap-gutter-md';
    nameContent.append(createIcon(model.iconFor(item), iconColor, 'text-[18px]'));
    const name = document.createElement('span');
    name.dataset.designTextToken = 'body-md';
    name.className = 'font-body text-body-md text-dark-on-surface';
    name.textContent = item.name;
    nameContent.append(name);
    nameCell.append(nameContent);
    element.append(nameCell);

    const sizeCell = document.createElement('td');
    sizeCell.className = 'py-gutter-sm px-gutter-lg text-right';
    const size = document.createElement('span');
    size.dataset.designTextToken = 'mono-sm';
    size.className = 'font-mono text-mono-sm text-dark-on-surface-variant tabular-nums';
    size.textContent = item.type === 'directory' ? '—' : model.formatSize(item.size);
    sizeCell.append(size);
    element.append(sizeCell);

    const modifiedCell = document.createElement('td');
    modifiedCell.className = 'py-gutter-sm px-gutter-lg';
    const modified = document.createElement('span');
    modified.dataset.designTextToken = 'body-sm';
    modified.className = 'font-body text-body-sm text-dark-on-surface-variant';
    modified.textContent = model.formatModified(item.modifiedAt);
    modifiedCell.append(modified);
    element.append(modifiedCell);

    const typeCell = document.createElement('td');
    typeCell.className = 'py-gutter-sm px-gutter-lg';
    const type = document.createElement('span');
    type.dataset.designTextToken = 'body-sm';
    type.className = 'font-body text-body-sm text-dark-on-surface-variant';
    type.textContent = model.typeLabel(item);
    typeCell.append(type);
    element.append(typeCell);
    return element;
  }

  function renderBreadcrumbs() {
    const breadcrumb = document.querySelector('[aria-label="Breadcrumb"]');
    breadcrumb.replaceChildren();
    const parts = model.breadcrumbs(state.currentPath);
    parts.forEach((part, index) => {
      const current = index === parts.length - 1;
      if (index > 0) {
        const separator = document.createElement('span');
        separator.className = 'text-dark-outline';
        separator.textContent = '/';
        breadcrumb.append(separator);
      }

      if (current) {
        const label = document.createElement('span');
        label.id = 'current-folder-crumb';
        label.dataset.designTextToken = 'title-md';
        label.className = 'font-title text-title-md text-dark-on-surface';
        label.textContent = part.name;
        breadcrumb.append(label);
      } else {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.action = 'navigate-path';
        button.dataset.path = part.path;
        button.dataset.designTextToken = 'body-md';
        button.className = 'font-body text-body-md text-dark-on-surface-variant hover:text-dark-on-surface';
        button.textContent = part.name;
        breadcrumb.append(button);
      }
    });
  }

  function updateSortHeaders() {
    for (const header of document.querySelectorAll('[data-sort-key]')) {
      const key = header.dataset.sortKey;
      const active = key === state.sortKey;
      header.setAttribute('aria-sort', active
        ? state.sortDirection === 'asc' ? 'ascending' : 'descending'
        : 'none');
      header.setAttribute('aria-label', `Sort by ${sortLabels[key] || key}${active
        ? `, ${state.sortDirection === 'asc' ? 'ascending' : 'descending'}`
        : ''}`);
    }
  }

  function renderStatus(filtered) {
    const selectedVisible = filtered.reduce(
      (count, item) => count + Number(state.selection.has(item.name)),
      0
    );
    const footer = document.getElementById('status-count');
    const loading = state.pendingPath ? ' • Loading…' : '';
    footer.textContent = `${filtered.length} of ${state.items.length} items • ${selectedVisible} selected${loading}`;
    footer.setAttribute('aria-live', 'polite');
  }

  function render() {
    const filtered = visibleItems();
    const tbody = document.getElementById('file-table-body');
    const grid = document.getElementById('grid-view');
    const list = state.view === 'list';
    const target = list ? tbody : grid;
    const version = ++renderVersion;
    (list ? grid : tbody).replaceChildren();
    target.replaceChildren();
    renderBreadcrumbs();
    updateSortHeaders();
    renderStatus(filtered);
    updateContextMenu();

    let index = 0;
    function renderChunk() {
      if (version !== renderVersion) return;
      const fragment = document.createDocumentFragment();
      const end = Math.min(index + 200, filtered.length);
      for (; index < end; index += 1) {
        fragment.append(createFileElement(filtered[index], !list));
      }
      target.append(fragment);
      if (index < filtered.length) requestAnimationFrame(renderChunk);
    }
    if (filtered.length) renderChunk();
  }

  function setView(mode) {
    state.view = mode;
    const list = mode === 'list';
    document.getElementById('list-view').hidden = !list;
    document.getElementById('grid-view').hidden = list;
    document.getElementById('btn-list-view').classList.toggle('bg-dark-surface-container-high', list);
    document.getElementById('btn-list-view').classList.toggle('text-dark-on-surface', list);
    document.getElementById('btn-grid-view').classList.toggle('bg-dark-surface-container-high', !list);
    document.getElementById('btn-grid-view').classList.toggle('text-dark-on-surface', !list);
    render();
  }

  function friendlyFileError(error) {
    return typeof error?.message === 'string' && error.message
      ? error.message
      : 'Could not load the directory. Use Refresh to try again.';
  }

  async function loadDirectory(requestedPath) {
    let directoryPath;
    try {
      directoryPath = model.normalizePath(requestedPath);
    } catch {
      window.serverFileHubUI.notify('The directory path is invalid.', 'error');
      return false;
    }
    const existingRequest = state.inFlight.get(directoryPath);
    if (existingRequest) return existingRequest;

    const requestId = ++state.requestId;
    state.pendingPath = directoryPath;
    renderStatus(visibleItems());
    const request = (async () => {
      try {
        const result = await window.serverFileHub.listFiles(directoryPath);
        if (requestId !== state.requestId) return false;
        const nextItems = Array.isArray(result?.items) ? result.items : null;
        if (!nextItems || typeof result.path !== 'string') {
          throw new Error('The server returned an invalid directory listing. Use Refresh to try again.');
        }

        const nextPath = model.normalizePath(result.path);
        if (state.currentPath !== nextPath) {
          state.selection.clear();
          state.anchorName = null;
        } else {
          const availableNames = new Set(nextItems.map((item) => item.name));
          state.selection = new Set([...state.selection].filter((name) => availableNames.has(name)));
          if (!availableNames.has(state.anchorName)) state.anchorName = null;
        }
        state.currentPath = nextPath;
        state.items = nextItems;
        state.pendingPath = null;
        render();
        return true;
      } catch (error) {
        if (requestId !== state.requestId) return false;
        state.pendingPath = null;
        renderStatus(visibleItems());
        window.serverFileHubUI.notify(`${friendlyFileError(error)} Use Refresh to retry.`, 'error');
        return false;
      } finally {
        state.inFlight.delete(directoryPath);
        if (requestId === state.requestId && state.pendingPath === directoryPath) {
          state.pendingPath = null;
          renderStatus(visibleItems());
        }
      }
    })();
    state.inFlight.set(directoryPath, request);
    return request;
  }

  function closeContextMenu() {
    document.getElementById('context-menu').hidden = true;
  }

  function updateSelectionView() {
    const itemsByName = new Map(state.items.map((item) => [item.name, item]));
    const grid = state.view === 'grid';
    for (const element of document.querySelectorAll('[data-action="select-file"]')) {
      const item = itemsByName.get(element.dataset.name);
      if (item) setItemSelectionAppearance(element, item, grid);
    }
    renderStatus(visibleItems());
    updateContextMenu();
  }

  function openContextMenu(event, element) {
    const menu = document.getElementById('context-menu');
    menu.style.left = `${Math.max(0, Math.min(event.clientX, window.innerWidth - 210))}px`;
    menu.style.top = `${Math.max(0, Math.min(event.clientY, window.innerHeight - 250))}px`;
    menu.hidden = false;
    if (!state.selection.has(element.dataset.name)) {
      state.selection = new Set([element.dataset.name]);
      state.anchorName = element.dataset.name;
      updateSelectionView();
    }
  }

  function selectFromElement(element, event) {
    const filtered = visibleItems();
    const visibleNames = filtered.map((item) => item.name);
    const modifiers = { ctrlKey: event.ctrlKey || event.metaKey, shiftKey: event.shiftKey };
    const result = model.selectItem(
      state.selection,
      element.dataset.name,
      visibleNames,
      modifiers,
      state.anchorName
    );
    state.selection = result.selection;
    state.anchorName = result.anchorName;
    closeContextMenu();
    updateSelectionView();
  }

  function sortBy(key) {
    if (!Object.hasOwn(sortLabels, key)) return;
    if (state.sortKey === key) {
      state.sortDirection = state.sortDirection === 'asc' ? 'desc' : 'asc';
    } else {
      state.sortKey = key;
      state.sortDirection = 'asc';
    }
    render();
  }

  function parentPath() {
    const segments = state.currentPath.split('/').filter(Boolean);
    return segments.length > 1 ? `/${segments.slice(0, -1).join('/')}` : '/';
  }

  function selectedItems() {
    return state.items.filter((item) => state.selection.has(item.name));
  }

  function itemPath(item) {
    return model.childPath(state.currentPath, item.name);
  }

  function updateContextMenu() {
    const items = selectedItems();
    const supported = items.length > 0 && items.every((item) => ['file', 'directory'].includes(item.type));
    const single = items.length === 1;
    const availability = {
      Open: single && items[0].type === 'directory',
      'Copy Path': single,
      Download: items.length > 0 && items.every((item) => item.type === 'file'),
      Rename: single && supported,
      Copy: supported,
      Move: supported,
      Delete: supported
    };
    for (const button of document.querySelectorAll('#context-menu [data-command]')) {
      const disabled = state.operationPending || availability[button.dataset.command] === false;
      button.disabled = disabled;
      button.setAttribute('aria-disabled', String(disabled));
      button.classList.toggle('opacity-50', disabled);
      button.classList.toggle('cursor-not-allowed', disabled);
    }
  }

  function setOperationBusy(busy) {
    state.operationPending = busy;
    document.getElementById('file-operation-name').disabled = busy;
    document.getElementById('file-operation-destination').disabled = busy;
    document.getElementById('file-operation-submit').disabled = busy;
    for (const button of document.querySelectorAll('#file-operation-modal [data-action="cancel-operation"]')) {
      button.disabled = busy;
    }
    document.getElementById('file-operation-submit').textContent = busy ? 'Working…' : operationSubmitLabel();
  }

  function operationSubmitLabel() {
    if (state.modalOperation?.type === 'upload') return 'Choose files';
    if (state.modalOperation?.type === 'copy') return 'Copy';
    if (state.modalOperation?.type === 'move') return 'Move';
    return state.modalOperation?.type === 'rename' ? 'Save' : 'Create';
  }

  function openOperationModal(type, item = null) {
    if (state.operationPending) return;
    const title = {
      'create-directory': 'New Folder',
      'create-file': 'New File',
      rename: 'Rename',
      upload: 'Upload files',
      copy: 'Copy items',
      move: 'Move items'
    }[type];
    if (!title) return;

    state.modalOperation = {
      type,
      filePath: item ? itemPath(item) : null
    };
    const modal = document.getElementById('file-operation-modal');
    const nameField = document.getElementById('file-operation-name-field');
    const destinationField = document.getElementById('file-operation-destination-field');
    const nameInput = document.getElementById('file-operation-name');
    const destinationInput = document.getElementById('file-operation-destination');
    const nameLabel = document.getElementById('file-operation-name-label');
    const destinationLabel = document.getElementById('file-operation-destination-label');
    document.getElementById('file-operation-title').textContent = title;

    const needsName = ['create-directory', 'create-file', 'rename'].includes(type);
    nameField.hidden = !needsName;
    destinationField.hidden = !['copy', 'move', 'upload'].includes(type);
    nameLabel.textContent = type === 'create-file' ? 'File name' : type === 'rename' ? 'New name' : 'Folder name';
    nameInput.value = type === 'rename' ? item.name : '';
    nameInput.placeholder = type === 'rename' ? item.name : type === 'create-file' ? 'e.g. notes.txt' : 'e.g. backups';
    destinationLabel.textContent = type === 'upload' ? 'Upload to server path' : 'Destination server path';
    destinationInput.value = type === 'upload' ? state.currentPath : '';
    destinationInput.placeholder = type === 'upload' ? state.currentPath : 'e.g. /backups';
    document.getElementById('file-operation-submit').textContent = operationSubmitLabel();
    modal.hidden = false;
    closeContextMenu();
    (needsName ? nameInput : destinationInput).focus();
  }

  function closeOperationModal() {
    if (state.operationPending) return;
    document.getElementById('file-operation-modal').hidden = true;
    state.modalOperation = null;
    document.getElementById('file-operation-name').value = '';
    document.getElementById('file-operation-destination').value = '';
  }

  function validateNameInput(value) {
    return typeof value === 'string' && value.length <= 255 && value.trim().length > 0
      && value !== '.' && value !== '..' && !/[\\/\0-\x1f\x7f]/.test(value);
  }

  function serverParentPath(filePath) {
    const separator = filePath.lastIndexOf('/');
    return separator <= 0 ? '/' : filePath.slice(0, separator);
  }

  function handleTransferSnapshot(transfers) {
    if (!Array.isArray(transfers)) return;
    for (const transfer of transfers) {
      if (!transfer || typeof transfer.id !== 'string') continue;
      if (transfer.direction !== 'upload' || transfer.status !== 'completed'
          || state.refreshedUploadIds.has(transfer.id)) continue;
      if (serverParentPath(transfer.serverPath || '') !== state.currentPath) continue;
      state.refreshedUploadIds.add(transfer.id);
      void loadDirectory(state.currentPath);
    }
  }

  async function refreshAfterOperation() {
    if (window.serverFileHubUI.getState().connectionStatus !== 'connected') return false;
    return loadDirectory(state.currentPath);
  }

  function showBatchResult(action, results, refreshFailed = false) {
    const succeeded = results.filter((result) => result.success);
    const failed = results.filter((result) => !result.success);
    const noun = action === 'delete' ? 'deleted' : action === 'copy' ? 'copied' : 'moved';
    const messages = [`${succeeded.length} ${noun}; ${failed.length} failed.`];
    for (const result of failed) {
      const target = result.filePath || result.sourcePath || '';
      const name = target.split('/').filter(Boolean).pop() || target;
      messages.push(`${name}: ${result.message}`);
    }
    if (refreshFailed && succeeded.length) messages.push('The operation succeeded, but the directory could not be refreshed; use Refresh.');
    const hasErrors = failed.length > 0 || refreshFailed;
    window.serverFileHubUI.notify(messages.join(' • '), hasErrors ? 'error' : 'success', {
      persistent: hasErrors
    });
  }

  async function runDelete() {
    if (state.operationPending) return;
    const items = selectedItems();
    if (!items.length) return;
    state.operationPending = true;
    updateContextMenu();
    try {
      const result = await window.serverFileHub.deleteFiles(items.map((item) => ({
        filePath: itemPath(item),
        recursive: item.type === 'directory'
      })));
      if (result.cancelled) return;

      const successes = new Set(result.results.filter((entry) => entry.success).map((entry) => entry.filePath));
      if (successes.size) {
        state.items = state.items.filter((item) => !successes.has(itemPath(item)));
        state.selection = new Set([...state.selection].filter((name) => {
          const item = state.items.find((entry) => entry.name === name);
          return item && !successes.has(itemPath(item));
        }));
        state.anchorName = null;
        render();
      }
      const refreshFailed = successes.size ? !(await refreshAfterOperation()) : false;
      showBatchResult('delete', result.results, refreshFailed);
    } catch (error) {
      window.serverFileHubUI.notify(error.message || 'Could not delete the selected items.', 'error');
    } finally {
      state.operationPending = false;
      updateContextMenu();
    }
  }

  async function runTransfer(action, destinationDirectory) {
    if (state.operationPending) return;
    const items = selectedItems();
    if (!items.length) return;
    state.operationPending = true;
    updateContextMenu();
    const sourcePaths = items.map(itemPath);
    try {
      const result = action === 'copy'
        ? await window.serverFileHub.copyFiles(sourcePaths, destinationDirectory)
        : await window.serverFileHub.moveFiles(sourcePaths, destinationDirectory);
      const succeeded = new Set(result.results
        .filter((entry) => entry.success)
        .map((entry) => entry.sourcePath));
      if (succeeded.size) {
        state.selection = new Set([...state.selection].filter((name) => {
          const item = state.items.find((entry) => entry.name === name);
          return !item || !succeeded.has(itemPath(item));
        }));
        if (action === 'move') {
          state.items = state.items.filter((item) => !succeeded.has(itemPath(item)));
        }
        state.anchorName = null;
        render();
      }
      const refreshFailed = succeeded.size ? !(await refreshAfterOperation()) : false;
      showBatchResult(action, result.results, refreshFailed);
    } catch (error) {
      window.serverFileHubUI.notify(error.message || `Could not ${action} the selected items.`, 'error');
    } finally {
      state.operationPending = false;
      updateContextMenu();
    }
  }

  async function submitOperation() {
    if (!state.modalOperation || state.operationPending) return;
    const operation = state.modalOperation;
    const nameInput = document.getElementById('file-operation-name');
    const destinationInput = document.getElementById('file-operation-destination');

    if (['create-directory', 'create-file', 'rename'].includes(operation.type)
        && !validateNameInput(nameInput.value)) {
      window.serverFileHubUI.notify('Enter a valid name without path separators.', 'error');
      nameInput.focus();
      return;
    }

    let destinationDirectory;
    if (['copy', 'move', 'upload'].includes(operation.type)) {
      try {
        destinationDirectory = model.normalizePath(destinationInput.value);
      } catch {
        window.serverFileHubUI.notify('Enter a valid root-relative destination directory.', 'error');
        destinationInput.focus();
        return;
      }
      if (operation.type !== 'upload') {
        for (const item of selectedItems()) {
          if (model.isSameOrDescendant(itemPath(item), model.childPath(destinationDirectory, item.name))) {
            window.serverFileHubUI.notify(
              `${item.name}: the destination cannot be the item itself or one of its descendants.`,
              'error'
            );
            destinationInput.focus();
            return;
          }
        }
      }
    }

    setOperationBusy(true);
    try {
      if (operation.type === 'create-directory') {
        await window.serverFileHub.createDirectory(state.currentPath, nameInput.value);
      } else if (operation.type === 'create-file') {
        await window.serverFileHub.createFile(state.currentPath, nameInput.value);
      } else if (operation.type === 'rename') {
        await window.serverFileHub.renameFile(operation.filePath, nameInput.value);
      } else if (operation.type === 'upload') {
        const result = await window.serverFileHub.startUpload(destinationDirectory);
        setOperationBusy(false);
        closeOperationModal();
        if (result.cancelled) return;
        const transfers = await window.serverFileHub.getTransfers();
        handleTransferSnapshot(transfers);
        window.serverFileHubUI.notify(
          `${result.transferIds.length} upload${result.transferIds.length === 1 ? '' : 's'} added to Transfers.`,
          'success'
        );
        return;
      } else {
        setOperationBusy(false);
        closeOperationModal();
        await runTransfer(operation.type, destinationDirectory);
        return;
      }

      setOperationBusy(false);
      closeOperationModal();
      state.selection.clear();
      state.anchorName = null;
      render();
      const refreshed = await refreshAfterOperation();
      const label = operation.type === 'create-directory'
        ? 'Folder created.'
        : operation.type === 'create-file'
          ? 'File created.'
          : 'Item renamed.';
      window.serverFileHubUI.notify(
        refreshed ? label : `${label} The directory could not be refreshed; use Refresh.`,
        refreshed ? 'success' : 'warning',
        { persistent: !refreshed }
      );
    } catch (error) {
      setOperationBusy(false);
      window.serverFileHubUI.notify(error.message || 'The file operation failed.', 'error');
      nameInput.focus();
    }
  }

  async function handleContextCommand(command) {
    if (state.operationPending) return;
    const items = selectedItems();
    if (command === 'Open') {
      if (items.length === 1 && items[0].type === 'directory') {
        void loadDirectory(itemPath(items[0]));
      }
      return;
    }
    if (command === 'Copy Path') {
      if (items.length !== 1) return;
      try {
        await window.serverFileHub.copyFilePath(itemPath(items[0]));
        window.serverFileHubUI.notify('Server path copied to the clipboard.', 'success');
      } catch (error) {
        window.serverFileHubUI.notify(error.message || 'Could not copy the server path.', 'error');
      }
      return;
    }
    if (command === 'Download') {
      const filePaths = items
        .filter((item) => item.type === 'file')
        .map(itemPath);
      if (!filePaths.length || filePaths.length !== items.length) return;
      try {
        const result = await window.serverFileHub.startDownloads(filePaths);
        window.serverFileHubUI.notify(
          result.transferIds.length
            ? `${result.transferIds.length} download${result.transferIds.length === 1 ? '' : 's'} added to Transfers.`
            : 'No downloads were started.',
          result.cancelled ? 'info' : 'success'
        );
      } catch (error) {
        window.serverFileHubUI.notify(error.message || 'Could not start the downloads.', 'error');
      }
      return;
    }
    if (command === 'Rename') {
      if (items.length === 1 && ['file', 'directory'].includes(items[0].type)) {
        openOperationModal('rename', items[0]);
      }
      return;
    }
    if (command === 'Copy' || command === 'Move') {
      if (items.length && items.every((item) => ['file', 'directory'].includes(item.type))) {
        openOperationModal(command.toLowerCase());
      }
      return;
    }
    if (command === 'Delete') {
      if (items.length && items.every((item) => ['file', 'directory'].includes(item.type))) {
        await runDelete();
      }
      return;
    }
    window.serverFileHubUI.notify('This file action is not available.');
  }

  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return;
    const header = event.target.closest('[data-sort-key]');
    if (header) {
      sortBy(header.dataset.sortKey);
      return;
    }

    const action = event.target.closest('[data-action]');
    if (action) {
      switch (action.dataset.action) {
        case 'settings':
          window.serverFileHubUI.notify('Settings are not part of this stage.');
          break;
        case 'navigate-path':
          void loadDirectory(action.dataset.path);
          break;
        case 'refresh':
          void loadDirectory(state.currentPath);
          break;
        case 'view':
          setView(action.dataset.view);
          break;
        case 'new-folder':
          openOperationModal('create-directory');
          break;
        case 'new-file':
          openOperationModal('create-file');
          break;
        case 'submit-operation':
          void submitOperation();
          break;
        case 'cancel-operation':
          closeOperationModal();
          break;
        case 'upload':
          openOperationModal('upload');
          break;
        case 'select-file':
          selectFromElement(action, event);
          break;
        case 'context':
          closeContextMenu();
          void handleContextCommand(action.dataset.command);
          break;
        default:
          break;
      }
    } else if (!event.target.closest('#context-menu') && !event.target.closest('#file-operation-modal')) {
      state.selection.clear();
      state.anchorName = null;
      updateSelectionView();
    }

    if (!event.target.closest('#context-menu') && !event.target.closest('[data-action="select-file"]')) {
      closeContextMenu();
    }
    if (event.target.id === 'file-operation-modal') closeOperationModal();
  });

  document.addEventListener('keydown', (event) => {
    if (state.modalOperation && event.key === 'Escape') {
      event.preventDefault();
      closeOperationModal();
      return;
    }
    if (state.modalOperation && event.key === 'Enter') {
      event.preventDefault();
      void submitOperation();
      return;
    }
    if (event.target instanceof Element
        && event.target.closest('input, textarea, select, [contenteditable="true"]')) return;

    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      state.selection = model.selectVisibleItems(visibleItems());
      state.anchorName = null;
      updateSelectionView();
      return;
    }
    if (event.key === 'Escape') {
      state.selection.clear();
      state.anchorName = null;
      closeContextMenu();
      updateSelectionView();
      return;
    }
    if (event.key === 'Backspace' || (event.altKey && event.key === 'ArrowLeft')) {
      if (state.currentPath !== '/') {
        event.preventDefault();
        void loadDirectory(parentPath());
      }
      return;
    }
    if ((event.key === 'Enter' || event.key === ' ') && event.target instanceof Element) {
      const header = event.target.closest('[data-sort-key]');
      if (header) {
        event.preventDefault();
        sortBy(header.dataset.sortKey);
        return;
      }
      const element = event.target.closest('[data-action="select-file"]');
      if (element) {
        event.preventDefault();
        const item = state.items.find((entry) => entry.name === element.dataset.name);
        if (event.key === 'Enter' && item?.type === 'directory') {
          void loadDirectory(model.childPath(state.currentPath, item.name));
        } else {
          selectFromElement(element, event);
        }
      }
    }
  });

  document.addEventListener('dblclick', (event) => {
    if (!(event.target instanceof Element)) return;
    const element = event.target.closest('[data-action="select-file"]');
    if (!element) return;
    const item = state.items.find((entry) => entry.name === element.dataset.name);
    if (item?.type === 'directory') {
      void loadDirectory(model.childPath(state.currentPath, item.name));
    } else if (item?.type === 'file') {
      window.serverFileHubUI.notify('File preview is not implemented in this stage.');
    }
  });

  document.addEventListener('contextmenu', (event) => {
    if (!(event.target instanceof Element)) return;
    const element = event.target.closest('[data-action="select-file"]');
    if (!element) return;
    event.preventDefault();
    openContextMenu(event, element);
  });

  document.getElementById('file-search').addEventListener('input', (event) => {
    state.query = event.target.value;
    render();
  });

  window.serverFileHubUI.initPage('files').then(({ active }) => {
    if (active) {
      setView(state.view);
      void loadDirectory('/');
      window.serverFileHub.onTransfersChanged(handleTransferSnapshot);
      void window.serverFileHub.getTransfers().then(handleTransferSnapshot).catch(() => {
        window.serverFileHubUI.notify('Could not read transfer status.', 'error');
      });
    }
  }).catch(() => window.serverFileHubUI.notify('Could not verify the active connection.', 'error'));
})();
