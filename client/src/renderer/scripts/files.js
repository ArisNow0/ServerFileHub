(() => {
  const { t } = window.serverFileHubI18n;
  const model = window.serverFileHubFileModel;
  const previewModel = window.serverFileHubFilePreviewModel;
  if (!model || !previewModel) {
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
    previewInFlight: new Map(),
    modalOperation: null,
    operationPending: false,
    refreshedUploadIds: new Set(),
    preview: null,
    unsavedPrompt: null
  };
  const sortLabels = {
    name: 'Name',
    size: 'Size',
    modifiedAt: 'Modified',
    type: 'Type'
  };
  let renderVersion = 0;
  const browser = document.getElementById('file-browser');
  const consoleButton = document.querySelector('[data-action="console"]:not([data-command])');
  const contextConsole = document.querySelector('#context-menu [data-action="console"]');
  const dropHint = document.getElementById('drop-hint');
  const dragProgress = document.getElementById('drag-progress');
  const cancelDrag = document.getElementById('cancel-drag');
  const browserHelp = document.getElementById('browser-help');
  const dropUploads = new Set();
  let clipboard = { action: null, sourcePaths: [] };
  let cutPaths = new Set();
  const exportHandles = new Map();
  const exportIndicators = new Map();
  const nativeTransfers = new Map();
  let dragged = null;
  let dragGhost = null;
  let highlighted = null;
  let suppressClick = false;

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
    element.dataset.cut = String(cutPaths.has(itemPath(item)));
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
    const location = atLocations() && window.serverFileHubUI.getState().serverInfo.locations
      .find(entry => entry.name === item.name);
    const icon = location?.disk ? 'hard_drive' : model.iconFor(item);
    const label = location ? locationLabel(location) : item.name;
    const element = document.createElement(grid ? 'div' : 'tr');
    element.dataset.name = item.name;
    element.dataset.action = 'select-file';
    element.dataset.type = item.type;
    if (item.type === 'directory') element.dataset.dropDirectory = itemPath(item);
    let exportHandle;
    if (item.type === 'file') {
      exportHandle = document.createElement('button');
      exportHandle.type = 'button';
      exportHandle.draggable = true;
      exportHandle.dataset.dragFile = itemPath(item);
      exportHandle.append(createIcon('desktop_windows', 'text-accent', 'text-[17px]'));
      exportHandles.set(exportHandle.dataset.dragFile, exportHandle);
      paintExportHandle(exportHandle);
    }
    element.tabIndex = 0;
    setItemSelectionAppearance(element, item, grid);

    const iconColor = item.type === 'directory' ? 'text-accent' : 'text-dark-on-surface-variant';
    if (grid) {
      element.append(createIcon(icon, iconColor, 'text-[36px]'));

      const name = document.createElement('span');
      name.dataset.designTextToken = 'body-md';
      name.className = 'font-body text-body-md text-dark-on-surface break-all';
      name.textContent = label;
      element.append(name);

      const size = document.createElement('span');
      size.dataset.designTextToken = 'mono-sm';
      size.className = 'font-mono text-mono-sm text-dark-on-surface-variant tabular-nums';
      size.textContent = item.type === 'directory' ? '—' : model.formatSize(item.size);
      element.append(size);
      if (exportHandle) element.append(exportHandle);
      return element;
    }

    const nameCell = document.createElement('td');
    nameCell.className = 'py-gutter-sm px-gutter-lg';
    const nameContent = document.createElement('div');
    nameContent.className = 'flex items-center gap-gutter-md';
    nameContent.append(createIcon(icon, iconColor, 'text-[18px]'));
    const name = document.createElement('span');
    name.dataset.designTextToken = 'body-md';
    name.className = 'font-body text-body-md text-dark-on-surface';
    name.textContent = label;
    nameContent.append(name);
    if (exportHandle) nameContent.append(exportHandle);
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
    type.textContent = location?.disk ? t('Disk') : model.typeLabel(item);
    typeCell.append(type);
    element.append(typeCell);
    return element;
  }

  function createParentEntry(grid) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.action = 'navigate-path';
    button.dataset.path = parentPath();
    if (button.dataset.path !== '/' || !window.serverFileHubUI.getState().serverInfo?.locations) {
      button.dataset.dropDirectory = button.dataset.path;
    }
    button.dataset.parentEntry = 'true';
    button.className = grid ? 'parent-entry parent-grid' : 'parent-entry';
    button.title = t('Open parent folder');
    button.setAttribute('aria-label', button.title);
    button.append(createIcon('folder', 'text-accent', grid ? 'text-[36px]' : 'text-[18px]'), '..');
    if (grid) return button;
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 4;
    cell.append(button);
    row.append(cell);
    return row;
  }

  function atLocations() {
    return state.currentPath === '/' && Boolean(window.serverFileHubUI.getState().serverInfo?.locations);
  }

  function locationLabel(location) {
    const windows = window.serverFileHubUI.getState().serverInfo?.platform === 'win32';
    return location.disk && windows && /^[A-Za-z]$/.test(location.name) ? location.name + ':' : location.name;
  }

  function renderLocations() {
    const tabs = document.getElementById('location-tabs');
    const { serverInfo, locationPaths, rememberDirectory } = window.serverFileHubUI.getState();
    tabs.hidden = !serverInfo?.locations;
    if (tabs.hidden) return;
    tabs.replaceChildren();
    const active = state.currentPath.split('/')[1];
    for (const item of [{ name: '' }, ...serverInfo.locations]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.action = 'navigate-path';
      const root = '/' + item.name;
      button.dataset.path = rememberDirectory && locationPaths?.[item.name] || root;
      button.title = button.dataset.path;
      if (item.name) button.dataset.dropDirectory = button.dataset.path;
      if (item.name === active) button.setAttribute('aria-current', 'location');
      button.append(createIcon(item.disk ? 'hard_drive' : item.name ? 'folder' : 'storage', 'text-accent', 'text-[16px]'));
      button.append(item.name ? locationLabel(item) : t('Locations'));
      tabs.append(button);
    }
    for (const button of document.querySelectorAll('[data-action="new-folder"],[data-action="new-file"],[data-action="upload"]')) {
      button.disabled = atLocations();
    }
  }

  function renderBreadcrumbs() {
    const breadcrumb = document.querySelector('#breadcrumbs');
    breadcrumb.replaceChildren();
    const { serverInfo } = window.serverFileHubUI.getState();
    const parts = model.breadcrumbs(state.currentPath, serverInfo);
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
        if (index === 0 && !serverInfo?.locations && serverInfo?.rootDir) label.title = serverInfo.rootDir;
        breadcrumb.append(label);
      } else {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.action = 'navigate-path';
        button.dataset.path = part.path;
        if (index > 0 || !serverInfo?.locations) button.dataset.dropDirectory = part.path;
        button.dataset.designTextToken = 'body-md';
        button.className = 'font-body text-body-md text-dark-on-surface-variant hover:text-dark-on-surface';
        button.textContent = part.name;
        if (index === 0 && !serverInfo?.locations && serverInfo?.rootDir) button.title = serverInfo.rootDir;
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
      const sortLabel = t('Sort by {key}', { key: t(sortLabels[key] || key) });
      header.setAttribute('aria-label', active
        ? sortLabel + ', ' + t(state.sortDirection === 'asc' ? 'ascending' : 'descending')
        : sortLabel);
    }
  }

  function renderStatus(filtered) {
    browser.dataset.dropDisabled = state.pendingPath || state.preview || state.modalOperation
      || state.operationPending ? 'true' : '';
    const selectedVisible = filtered.reduce(
      (count, item) => count + Number(state.selection.has(item.name)),
      0
    );
    const footer = document.getElementById('status-count');
    const loading = state.pendingPath ? ' • ' + t('Loading…') : '';
    footer.textContent = t('{shown} of {total} items • {selected} selected', {
      shown: filtered.length, total: state.items.length, selected: selectedVisible
    }) + loading;
    footer.setAttribute('aria-live', 'polite');
  }

  function render() {
    exportHandles.clear();
    if (!atLocations() && window.serverFileHubUI.getState().serverInfo?.consoleDirectoryEnabled) {
      consoleButton.dataset.directory = state.currentPath;
      consoleButton.title = t('Open console here') + ' — ' + state.currentPath;
    } else {
      delete consoleButton.dataset.directory;
      consoleButton.removeAttribute('title');
    }
    if (atLocations()) delete browser.dataset.dropDirectory;
    else browser.dataset.dropDirectory = state.currentPath;
    const filtered = visibleItems();
    const tbody = document.getElementById('file-table-body');
    const grid = document.getElementById('grid-view');
    const list = state.view === 'list';
    const target = list ? tbody : grid;
    const version = ++renderVersion;
    (list ? grid : tbody).replaceChildren();
    target.replaceChildren();
    if (state.currentPath !== '/') target.append(createParentEntry(!list));
    renderLocations();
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
          if (window.serverFileHubUI.getState().serverInfo?.locations) {
            state.query = '';
            document.getElementById('file-search').value = '';
          }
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
        window.serverFileHubUI.notify(t(friendlyFileError(error)) + ' ' + t('Use Refresh to retry.'), 'error');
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
    if (!element) {
      state.selection.clear();
      state.anchorName = null;
      updateSelectionView();
    } else if (!state.selection.has(element.dataset.name)) {
      state.selection = new Set([element.dataset.name]);
      state.anchorName = element.dataset.name;
      updateSelectionView();
    }
    menu.hidden = false;
    menu.style.top = `${Math.max(0, Math.min(event.clientY, window.innerHeight - menu.offsetHeight - 8))}px`;
    void refreshClipboard();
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

  function formatPreviewSize(size) {
    return Number.isFinite(size) && size >= 0 ? model.formatSize(size) : '—';
  }

  function deduplicatedPreviewRequest(filePath, request) {
    const existing = state.previewInFlight.get(filePath);
    if (existing) return existing;
    const pending = Promise.resolve().then(request).finally(() => {
      if (state.previewInFlight.get(filePath) === pending) state.previewInFlight.delete(filePath);
    });
    state.previewInFlight.set(filePath, pending);
    return pending;
  }

  function currentPreviewItems() {
    return model.sortItems(state.items, 'name', 'asc')
      .filter((item) => item.type === 'file' && previewModel.classifyFile(item.name).kind === 'image');
  }

  function updateEditorHighlight() {
    const preview = state.preview;
    const code = document.getElementById('editor-highlight-code');
    const pre = document.getElementById('editor-highlight');
    if (!preview || preview.mode !== 'text') {
      code.textContent = '';
      return;
    }
    const language = preview.language;
    code.className = `language-${language}`;
    pre.className = `language-${language}`;
    const prism = window.Prism;
    if (language !== 'plain' && prism?.languages?.[language]) {
      code.innerHTML = prism.highlight(preview.content, prism.languages[language], language);
    } else {
      code.textContent = preview.content;
    }
  }

  function updateImageTransform() {
    const preview = state.preview;
    if (!preview || preview.mode !== 'image') return;
    const image = document.getElementById('preview-image');
    image.style.transform = `translate(calc(-50% + ${preview.offsetX}px), calc(-50% + ${preview.offsetY}px)) rotate(${preview.rotation}deg) scale(${preview.zoom})`;
    document.getElementById('image-zoom').textContent = `${Math.round(preview.zoom * 100)}%`;
  }

  function renderPreview() {
    const preview = state.preview;
    const modal = document.getElementById('file-preview-modal');
    modal.hidden = !preview;
    browser.dataset.dropDisabled = preview || state.pendingPath ? 'true' : '';
    if (!preview) return;

    document.getElementById('preview-file-name').textContent = preview.item.name;
    document.getElementById('preview-file-path').textContent = preview.path;
    document.getElementById('preview-loading').hidden = preview.status !== 'loading';
    document.getElementById('preview-error').hidden = preview.status !== 'error';
    document.getElementById('preview-error-message').textContent = t(preview.error || 'Could not load this file.');
    document.getElementById('editor-conflict').hidden = !preview.conflict;
    document.getElementById('editor-tools').hidden = preview.mode !== 'text' || preview.status !== 'ready';
    document.getElementById('image-tools').hidden = preview.mode !== 'image' || preview.status !== 'ready';
    document.getElementById('editor-surface').hidden = preview.mode !== 'text' || preview.status !== 'ready';
    document.getElementById('image-preview-panel').hidden = preview.mode !== 'image' || preview.status !== 'ready';
    const copyButton = modal.querySelector('[data-command="Copy"]');
    copyButton.textContent = t(preview.mode === 'image' ? 'Copy image' : 'Copy');
    copyButton.disabled = preview.mode === 'image' && preview.status !== 'ready';

    if (preview.mode === 'text') {
      const editor = document.getElementById('editor-content');
      if (editor.value !== preview.content) editor.value = preview.content;
      editor.disabled = preview.status !== 'ready' || preview.saving || preview.readOnly;
      document.getElementById('preview-language').textContent = t(preview.label)
        + (preview.readOnly ? ' • ' + t('Read only') : '');
      document.getElementById('preview-unsaved-state').textContent = preview.dirty ? t('Unsaved') : '';
      const saveButton = document.getElementById('save-file-button');
      saveButton.disabled = preview.status !== 'ready' || preview.saving || preview.readOnly || !preview.dirty;
      saveButton.textContent = t(preview.saving ? 'Saving…' : 'Save');
      updateEditorHighlight();
    }

    if (preview.mode === 'image') {
      const items = currentPreviewItems();
      const index = items.findIndex((item) => item.name === preview.item.name);
      document.querySelector('[data-action="previous-image"]').disabled = index <= 0;
      document.querySelector('[data-action="next-image"]').disabled = index < 0 || index >= items.length - 1;
      updateImageTransform();
    }
  }

  function askUnsavedChanges() {
    return new Promise((resolve) => {
      state.unsavedPrompt = resolve;
      const dialog = document.getElementById('unsaved-dialog');
      dialog.hidden = false;
      dialog.querySelector('[data-action="stay-in-editor"]').focus();
    });
  }

  function resolveUnsavedPrompt(choice) {
    const resolve = state.unsavedPrompt;
    if (!resolve) return;
    state.unsavedPrompt = null;
    document.getElementById('unsaved-dialog').hidden = true;
    if (choice === 'discard' && state.preview?.mode === 'text') {
      state.preview.content = state.preview.originalContent;
      state.preview.dirty = false;
      renderPreview();
    }
    resolve(choice);
  }

  async function savePreview() {
    const preview = state.preview;
    if (!preview || preview.mode !== 'text' || preview.status !== 'ready') return false;
    if (!preview.dirty) return true;
    if (preview.saving || preview.readOnly) return false;
    preview.saving = true;
    renderPreview();
    try {
      const result = await window.serverFileHub.saveTextFile(
        preview.path,
        preview.content,
        preview.version
      );
      if (state.preview !== preview) return false;
      preview.version = result.version;
      preview.originalContent = preview.content;
      preview.dirty = false;
      preview.conflict = false;
      void loadDirectory(state.currentPath);
      window.serverFileHubUI.notify('File saved on the server.', 'success');
      return true;
    } catch (error) {
      if (error?.code === 'FILE_CHANGED') {
        preview.conflict = true;
        renderPreview();
      }
      window.serverFileHubUI.notify(error.message || 'Could not save the file.', 'error', {
        persistent: true
      });
      return false;
    } finally {
      preview.saving = false;
      if (state.preview === preview) renderPreview();
    }
  }

  const canLeavePreview = previewModel.createUnsavedChangesGuard({
    isDirty: () => Boolean(state.preview?.dirty),
    ask: askUnsavedChanges,
    save: savePreview
  });

  async function closePreview() {
    if (!state.preview) return true;
    if (!await canLeavePreview()) return false;
    state.preview = null;
    const image = document.getElementById('preview-image');
    image.removeAttribute('src');
    image.style.transform = '';
    document.getElementById('editor-content').value = '';
    renderPreview();
    return true;
  }

  function updateImageFit() {
    const preview = state.preview;
    const image = document.getElementById('preview-image');
    const viewport = document.getElementById('image-viewport');
    if (!preview || preview.mode !== 'image' || !preview.width || !preview.height
        || !viewport.clientWidth || !viewport.clientHeight) return;
    const rotated = Math.abs(preview.rotation % 180) === 90;
    const width = rotated ? preview.height : preview.width;
    const height = rotated ? preview.width : preview.height;
    const availableWidth = Math.max(1, viewport.clientWidth - 32);
    const availableHeight = Math.max(1, viewport.clientHeight - 32);
    preview.zoom = Math.min(8, availableWidth / width, availableHeight / height);
    preview.fit = true;
    preview.offsetX = 0;
    preview.offsetY = 0;
    updateImageTransform();
    image.style.width = `${preview.width}px`;
    image.style.height = `${preview.height}px`;
  }

  function setPreviewError(preview, error) {
    if (state.preview !== preview) return;
    preview.status = 'error';
    preview.error = error?.message || 'Could not load this file.';
    renderPreview();
  }

  async function loadTextPreview(preview) {
    try {
      const result = await deduplicatedPreviewRequest(
        preview.path,
        () => window.serverFileHub.readTextFile(preview.path)
      );
      if (state.preview !== preview) return;
      preview.content = result.content;
      preview.originalContent = result.content;
      preview.version = result.version;
      preview.readOnly = result.writable === false;
      preview.status = 'ready';
      renderPreview();
      document.getElementById('editor-content').focus();
    } catch (error) {
      setPreviewError(preview, error);
    }
  }

  async function loadImagePreview(preview) {
    try {
      const result = await deduplicatedPreviewRequest(
        preview.path,
        () => window.serverFileHub.previewImage(preview.path)
      );
      if (state.preview !== preview) return;
      if (!result || result.path !== preview.path
          || !/^image\/(?:png|jpeg|gif|webp|bmp|svg\+xml)$/.test(result.mimeType)
          || !Number.isSafeInteger(result.size) || result.size < 0 || result.size > 8 * 1024 * 1024
          || typeof result.base64 !== 'string'
          || !/^[A-Za-z0-9+/]*={0,2}$/.test(result.base64)) {
        throw new Error('The server returned an invalid image preview.');
      }

      const image = document.getElementById('preview-image');
      preview.mimeType = result.mimeType;
      preview.size = result.size;
      image.alt = preview.item.name;
      image.onload = () => {
        if (state.preview !== preview) return;
        preview.status = 'ready';
        preview.width = image.naturalWidth;
        preview.height = image.naturalHeight;
        document.getElementById('image-format').textContent = t('Format: {format}', { format: result.mimeType });
        document.getElementById('image-dimensions').textContent = t('Dimensions: {size}', { size: `${preview.width} × ${preview.height}` });
        document.getElementById('image-size').textContent = t('Size: {size}', { size: formatPreviewSize(result.size) });
        renderPreview();
        requestAnimationFrame(() => {
          if (state.preview !== preview || !preview.fit) return;
          updateImageFit();
          renderPreview();
        });
      };
      image.onerror = () => setPreviewError(preview, new Error('The image data could not be displayed.'));
      image.src = `data:${result.mimeType};base64,${result.base64}`;
      renderPreview();
    } catch (error) {
      setPreviewError(preview, error);
    }
  }

  async function downloadFile(filePath, name) {
    try {
      const result = await window.serverFileHub.startDownloads([filePath]);
      if (result.cancelled) return;
      await reportTransfers(result, t('{name} added to Transfers.', { name }));
    } catch (error) {
      window.serverFileHubUI.notify(error.message || 'Could not download the file.', 'error');
    }
  }

  async function openFile(item) {
    if (!item || item.type !== 'file') return;
    const filePath = itemPath(item);
    if (state.preview?.path === filePath && state.preview.status !== 'error') return;
    const classification = previewModel.classifyFile(item.name);
    if (classification.kind === 'unknown') {
      if (window.confirm(t('Preview is not available for {name}. Download it instead?', { name: item.name }))) {
        await downloadFile(filePath, item.name);
      }
      return;
    }
    if (state.preview?.dirty && !await canLeavePreview()) return;

    const preview = {
      item,
      path: filePath,
      mode: classification.kind,
      status: 'loading',
      dirty: false,
      saving: false,
      error: '',
      content: '',
      originalContent: '',
      offsetX: 0,
      offsetY: 0,
      rotation: 0,
      zoom: 1,
      fit: true
    };
    if (classification.kind === 'text') Object.assign(preview, classification);
    state.preview = preview;
    const image = document.getElementById('preview-image');
    image.removeAttribute('src');
    renderPreview();

    if (preview.mode === 'text') await loadTextPreview(preview);
    else await loadImagePreview(preview);
  }

  async function retryPreview() {
    const preview = state.preview;
    if (!preview) return;
    preview.status = 'loading';
    preview.error = '';
    if (preview.mode === 'image') document.getElementById('preview-image').removeAttribute('src');
    renderPreview();
    if (preview.mode === 'text') await loadTextPreview(preview);
    else await loadImagePreview(preview);
  }

  async function reloadTextFromServer() {
    const preview = state.preview;
    if (!preview || preview.mode !== 'text' || !await canLeavePreview()) return;
    preview.status = 'loading';
    preview.conflict = false;
    preview.error = '';
    renderPreview();
    await loadTextPreview(preview);
  }

  function imageStep(direction) {
    const items = currentPreviewItems();
    const currentIndex = items.findIndex((item) => item.name === state.preview?.item.name);
    const next = items[currentIndex + direction];
    if (next) void openFile(next);
  }

  async function copyPreviewImage() {
    const preview = state.preview;
    if (preview?.mode !== 'image' || preview.status !== 'ready') return;
    try {
      const image = document.getElementById('preview-image');
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.getContext('2d').drawImage(image, 0, 0);
      const png = new Promise((resolve, reject) => {
        canvas.toBlob((blob) => {
          if (blob) resolve(blob);
          else reject(new Error('Could not encode the image.'));
        }, 'image/png');
      });
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      window.serverFileHubUI.notify('Image copied to clipboard.', 'success');
    } catch {
      window.serverFileHubUI.notify('Could not copy the image to the clipboard.', 'error');
    }
  }

  async function handlePreviewFileCommand(command) {
    const preview = state.preview;
    if (!preview) return;
    if (command === 'Copy' && preview.mode === 'image') {
      await copyPreviewImage();
      return;
    }
    if (command === 'Download') {
      await downloadFile(preview.path, preview.item.name);
      return;
    }
    if (!await canLeavePreview()) return;
    const item = preview.item;
    state.selection = new Set([item.name]);
    state.anchorName = item.name;
    updateSelectionView();
    if (command === 'Rename') {
      if (await closePreview()) openOperationModal('rename', item);
      return;
    }
    if (command === 'Copy' || command === 'Move') {
      if (await closePreview()) await handleContextCommand(command);
      return;
    }
    if (command === 'Delete') {
      if (await closePreview()) await runDelete();
    }
  }

  function changeImageZoom(multiplier, event = null) {
    const preview = state.preview;
    if (preview?.mode !== 'image' || preview.status !== 'ready') return;
    const zoom = Math.max(0.1, Math.min(8, preview.zoom * multiplier));
    if (event && zoom !== preview.zoom) {
      const bounds = imageViewport.getBoundingClientRect();
      const x = event.clientX - bounds.left - bounds.width / 2;
      const y = event.clientY - bounds.top - bounds.height / 2;
      const ratio = zoom / preview.zoom;
      preview.offsetX = x + (preview.offsetX - x) * ratio;
      preview.offsetY = y + (preview.offsetY - y) * ratio;
    }
    preview.fit = false;
    preview.zoom = zoom;
    updateImageTransform();
  }

  function rotateImage(degrees) {
    const preview = state.preview;
    if (!preview || preview.mode !== 'image') return;
    preview.rotation = (preview.rotation + degrees + 360) % 360;
    if (preview.fit) updateImageFit();
    else updateImageTransform();
  }

  function updateContextMenu() {
    const items = selectedItems();
    const locations = atLocations();
    const directory = items.length === 1 && items[0].type === 'directory'
      ? itemPath(items[0]) : !items.length && !locations ? state.currentPath : null;
    contextConsole.hidden = !directory || !window.serverFileHubUI.getState().serverInfo?.consoleDirectoryEnabled;
    if (contextConsole.hidden) delete contextConsole.dataset.directory;
    else contextConsole.dataset.directory = directory;
    const supported = items.length > 0 && items.every((item) => ['file', 'directory'].includes(item.type));
    const single = items.length === 1;
    const availability = {
      Open: single && ['directory', 'file'].includes(items[0].type),
      'Copy Path': single,
      Download: items.length > 0 && items.every((item) => item.type === 'file'),
      Rename: single && supported,
      Copy: supported,
      Cut: supported,
      Paste: Boolean(clipboard.action),
      'Paste to Windows': clipboard.sourcePaths.length > 0,
      Move: supported,
      Delete: supported
    };
    for (const button of document.querySelectorAll('#context-menu [data-command]')) {
      if (button !== contextConsole) button.hidden = locations && !['Open', 'Copy Path'].includes(button.dataset.command);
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
    document.getElementById('file-operation-submit').textContent = t(busy ? 'Working…' : operationSubmitLabel());
  }

  function operationSubmitLabel() {
    if (state.modalOperation?.type === 'upload') return 'Choose files';
    if (state.modalOperation?.type === 'copy') return 'Copy';
    if (state.modalOperation?.type === 'move') return 'Move';
    return state.modalOperation?.type === 'rename' ? 'Save' : 'Create';
  }

  function openOperationModal(type, item = null) {
    if (state.operationPending || atLocations()) return;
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
    document.getElementById('file-operation-title').textContent = t(title);

    const needsName = ['create-directory', 'create-file', 'rename'].includes(type);
    nameField.hidden = !needsName;
    destinationField.hidden = !['copy', 'move', 'upload'].includes(type);
    nameLabel.textContent = t(type === 'create-file' ? 'File name' : type === 'rename' ? 'New name' : 'Folder name');
    nameInput.value = type === 'rename' ? item.name : '';
    nameInput.placeholder = type === 'rename' ? item.name : t(type === 'create-file' ? 'e.g. notes.txt' : 'e.g. backups');
    destinationLabel.textContent = t(type === 'upload' ? 'Upload to server path' : 'Destination server path');
    destinationInput.value = type === 'upload' ? state.currentPath : '';
    destinationInput.placeholder = type === 'upload' ? state.currentPath : t('e.g. /backups');
    document.getElementById('file-operation-submit').textContent = t(operationSubmitLabel());
    modal.hidden = false;
    closeContextMenu();
    (needsName ? nameInput : destinationInput).focus();
    if (type === 'rename') {
      const position = model.renameCaretPosition(item);
      nameInput.setSelectionRange(position, position);
    }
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

  function paintExportHandle(handle) {
    const indicator = exportIndicators.get(handle.dataset.dragFile);
    const status = indicator?.status || 'idle';
    const percent = indicator?.percent;
    handle.dataset.exportStatus = status;
    handle.style.setProperty('--export-progress', `${percent || 0}%`);
    handle.title = t({
      idle: 'Click to prepare for Windows Explorer or Desktop',
      preparing: percent == null ? 'Preparing for Windows…' : t('Preparing for Windows') + ' • ' + percent + '%',
      ready: 'Ready — drag to Windows Explorer or Desktop',
      failed: 'Preparation failed — drag to retry'
    }[status]);
    handle.setAttribute('aria-label', handle.title);
  }

  function setExportIndicator(filePath, status, percent = null) {
    const previous = exportIndicators.get(filePath);
    if (previous?.status === status && previous?.percent === percent) return;
    clearTimeout(previous?.timer);
    if (status === 'idle') {
      exportIndicators.delete(filePath);
    } else {
      const indicator = { status, percent };
      if (status === 'ready') {
        indicator.timer = setTimeout(() => setExportIndicator(filePath, 'idle'), 5 * 60 * 1000);
      }
      exportIndicators.set(filePath, indicator);
    }
    const handle = exportHandles.get(filePath);
    if (handle) paintExportHandle(handle);
  }

  async function reportTransfers(result, message) {
    const transfers = await window.serverFileHub.getTransfers().catch(() => null);
    if (!transfers) {
      window.serverFileHubUI.notify('Could not read transfer status.', 'error');
      return;
    }
    const jobs = transfers.filter(job => result.transferIds.includes(job.id));
    const failed = jobs.find(job => job.status === 'failed');
    if (failed) window.serverFileHubUI.notify(`${failed.name}: ${t(failed.error)}`, 'error');
    else if (jobs.some(job => job.notifications !== false && job.status !== 'cancelled')) {
      window.serverFileHubUI.notify(message, 'info');
    }
    handleTransferSnapshot(transfers);
  }

  function updateDragProgress(transfers) {
    for (const transfer of transfers) {
      if (!dropUploads.has(transfer.id) || ['active', 'preparing', 'queued'].includes(transfer.status)) continue;
      if (transfer.status === 'interrupted') {
        dropUploads.delete(transfer.id);
        window.serverFileHubUI.notify('Upload interrupted. Open Transfers to resume.', 'warning');
        continue;
      }
      dropUploads.delete(transfer.id);
      if (transfer.notifications === false && transfer.status !== 'failed') continue;
      const message = transfer.status === 'completed'
        ? t('Uploaded {path}', { path: transfer.serverPath }) : `${transfer.name}: ${t(transfer.error || 'Upload cancelled.')}`;
      window.serverFileHubUI.notify(message, transfer.status === 'completed' ? 'success' : 'warning');
    }
    if (!nativeTransfers.size) return;
    const jobs = transfers.filter(transfer => nativeTransfers.has(transfer.id));
    for (const job of jobs) {
      if (job.status === 'completed') setExportIndicator(job.serverPath, 'ready');
      else if (job.status === 'failed') setExportIndicator(job.serverPath, 'failed');
      else if (job.status === 'cancelled') setExportIndicator(job.serverPath, 'idle');
      else {
        const percent = job.totalBytes > 0
          ? Math.min(99, Math.floor(job.transferredBytes * 100 / job.totalBytes)) : null;
        setExportIndicator(job.serverPath, 'preparing', percent);
      }
    }
    const running = jobs.filter(job => ['queued', 'preparing', 'active'].includes(job.status));
    cancelDrag.hidden = !running.length;
    if (running.length) {
      const bytes = jobs.reduce((total, job) => total + job.transferredBytes, 0);
      const total = jobs.reduce((sum, job) => sum + job.totalBytes, 0);
      const progress = jobs.every(job => job.totalBytes !== null) && total > 0
        ? `${Math.min(99, Math.floor(bytes * 100 / total))}% • ${formatPreviewSize(bytes)} / ${formatPreviewSize(total)}`
        : formatPreviewSize(bytes);
      dragProgress.textContent = t('Preparing for Windows') + ' • ' + progress;
      return;
    }
    const failed = jobs.find(job => job.status !== 'completed');
    const ready = jobs.length === nativeTransfers.size && !failed;
    nativeTransfers.clear();
    dragProgress.hidden = true;
    browserHelp.hidden = false;
    window.serverFileHubUI.notify(ready ? 'Ready. Drag the desktop icon to Windows Explorer or Desktop.'
      : failed?.error || 'Preparation cancelled.', ready ? 'success' : 'warning');
  }

  window.serverFileHub.onDragResult(async (channel, result) => {
    if (result.error) {
      window.serverFileHubUI.notify(result.error, 'error');
      return;
    }
    if (result.cancelled) return;
    if (result.ready) {
      for (const path of result.filePaths) setExportIndicator(path, 'ready');
      return;
    }
    if (result.started) {
      for (const path of result.filePaths) setExportIndicator(path, 'idle');
      const handedOff = new Set(result.filePaths);
      for (const [id, path] of nativeTransfers) {
        if (handedOff.has(path)) nativeTransfers.delete(id);
      }
      return;
    }
    if (channel === 'drag:drop') {
      for (const id of result.transferIds) dropUploads.add(id);
      const skipped = result.skipped ? ' ' + t('{count} skipped.', { count: result.skipped }) : '';
      await reportTransfers(result, t('{count} uploads added to Transfers.', { count: result.transferIds.length }) + skipped);
      return;
    } else {
      result.transferIds.forEach((id, index) => {
        const path = result.filePaths[index];
        nativeTransfers.set(id, path);
        setExportIndicator(path, 'preparing');
      });
      dragProgress.textContent = t('Preparing for Windows…');
      dragProgress.hidden = false;
      browserHelp.hidden = true;
      cancelDrag.hidden = false;
    }
    try {
      handleTransferSnapshot(await window.serverFileHub.getTransfers());
    } catch {
      window.serverFileHubUI.notify('Could not read transfer status.', 'error');
    }
  });

  cancelDrag.addEventListener('click', () => {
    void Promise.all(Array.from(nativeTransfers.keys(), id => window.serverFileHub.cancelTransfer(id)))
      .catch(() => window.serverFileHubUI.notify('Could not cancel preparation.', 'error'));
  });

  function handleTransferSnapshot(transfers) {
    if (!Array.isArray(transfers)) return;
    updateDragProgress(transfers);
    let refresh = false;
    for (const transfer of transfers) {
      if (!transfer || typeof transfer.id !== 'string') continue;
      if (transfer.direction !== 'upload' || transfer.status !== 'completed'
          || state.refreshedUploadIds.has(transfer.id)) continue;
      if (serverParentPath(transfer.serverPath || '') !== state.currentPath) continue;
      state.refreshedUploadIds.add(transfer.id);
      refresh = true;
    }
    if (refresh) void refreshAfterOperation();
  }

  async function refreshAfterOperation() {
    if (window.serverFileHubUI.getState().connectionStatus !== 'connected') return false;
    const current = state.currentPath;
    const pending = state.inFlight.get(current);
    if (pending) await pending;
    if (state.currentPath !== current || state.pendingPath) return true;
    return loadDirectory(state.currentPath);
  }

  function showBatchResult(action, results, refreshFailed = false) {
    const succeeded = results.filter((result) => result.success);
    const failed = results.filter((result) => !result.success);
    const messages = [t('{count} succeeded • {failed} failed.', { count: succeeded.length, failed: failed.length })];
    for (const result of failed) {
      const target = result.filePath || result.sourcePath || '';
      const name = target.split('/').filter(Boolean).pop() || target;
      messages.push(`${name}: ${t(result.message)}`);
    }
    if (refreshFailed && succeeded.length) messages.push(t('The operation succeeded, but the directory could not be refreshed; use Refresh.'));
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

  async function runTransfer(action, destinationDirectory, droppedItems = null) {
    if (state.operationPending) return;
    const items = droppedItems || selectedItems();
    if (!items.length) return;
    state.operationPending = true;
    browser.dataset.dropDisabled = 'true';
    updateContextMenu();
    const sourceDirectory = state.currentPath;
    let sourcePaths = items.map(itemPath);
    try {
      if (droppedItems) {
        const listing = await window.serverFileHub.inspectDirectory(destinationDirectory);
        const names = new Set(listing.items.map(item => item.name));
        const conflicts = items.filter(item => names.has(item.name));
        if (conflicts.length) {
          const message = t('Already in {directory}: {names}', {
            directory: destinationDirectory, names: conflicts.map(item => item.name).join(', ')
          });
          if (conflicts.length === items.length) {
            window.alert(message + '\n' + t('No items were changed.'));
            return;
          }
          if (!window.confirm(message + '\n' + t('Skip these items and {action} the rest?', {
            action: t(action === 'copy' ? 'Copy' : 'Move')
          }))) return;
          sourcePaths = sourcePaths.filter(file => !names.has(file.split('/').pop()));
        }
      }
      const result = action === 'copy'
        ? await window.serverFileHub.copyFiles(sourcePaths, destinationDirectory)
        : await window.serverFileHub.moveFiles(sourcePaths, destinationDirectory);
      const succeeded = new Set(result.results
        .filter((entry) => entry.success)
        .map((entry) => entry.sourcePath));
      if (succeeded.size && state.currentPath === sourceDirectory) {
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
      const refreshFailed = succeeded.size && [sourceDirectory, destinationDirectory].includes(state.currentPath)
        ? !(await refreshAfterOperation()) : false;
      showBatchResult(action, result.results, refreshFailed);
    } catch (error) {
      window.serverFileHubUI.notify(error.message || `Could not ${action} the selected items.`, 'error');
    } finally {
      state.operationPending = false;
      browser.dataset.dropDisabled = state.pendingPath || state.preview ? 'true' : '';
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
              t('{name}: the destination cannot be the item itself or one of its descendants.', { name: item.name }),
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
        await reportTransfers(result, t('{count} uploads added to Transfers.', { count: result.transferIds.length }));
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
        refreshed ? t(label) : t(label) + ' ' + t('The directory could not be refreshed; use Refresh.'),
        refreshed ? 'success' : 'warning',
        { persistent: !refreshed }
      );
    } catch (error) {
      setOperationBusy(false);
      window.serverFileHubUI.notify(error.message || 'The file operation failed.', 'error');
      nameInput.focus();
    }
  }

  function updateClipboard(value) {
    clipboard = value;
    cutPaths = new Set(value.action === 'move' ? value.sourcePaths : []);
    updateSelectionView();
  }

  async function refreshClipboard() {
    try {
      updateClipboard(await window.serverFileHub.getClipboardState());
    } catch {
      window.serverFileHubUI.notify('Could not check the file clipboard.', 'error');
    }
  }

  async function pasteFiles() {
    if (atLocations()) return window.serverFileHubUI.notify('Open a disk or folder before pasting.', 'info');
    if (state.operationPending || state.pendingPath) return;
    state.operationPending = true;
    updateContextMenu();
    try {
      const result = await window.serverFileHub.pasteFiles();
      if (result.cancelled) return;
      if (result.action === 'upload') {
        updateClipboard({ action: 'upload', sourcePaths: [] });
        for (const id of result.transferIds) dropUploads.add(id);
        const skipped = result.skipped ? ' ' + t('{count} skipped.', { count: result.skipped }) : '';
        await reportTransfers(result, t('{count} uploads added to Transfers.', { count: result.transferIds.length })
          + skipped + ' ' + t('Local files are kept.'));
        return;
      }
      updateClipboard(result.clipboard);
      const changed = result.results.some(item => item.success);
      const refreshFailed = changed && !await refreshAfterOperation();
      showBatchResult(result.action, result.results, refreshFailed);
    } catch (error) {
      window.serverFileHubUI.notify(error.message || 'Could not paste files.', 'error');
    } finally {
      state.operationPending = false;
      renderStatus(visibleItems());
      updateContextMenu();
    }
  }

  async function handleContextCommand(command) {
    if (state.operationPending) return;
    if (atLocations() && !['Open', 'Copy Path'].includes(command)) return;
    const items = selectedItems();
    if (command === 'Open') {
      if (items.length === 1 && items[0].type === 'directory') {
        void loadDirectory(itemPath(items[0]));
      } else if (items.length === 1 && items[0].type === 'file') {
        void openFile(items[0]);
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
        await reportTransfers(result, t('{count} downloads added to Transfers.', { count: result.transferIds.length }));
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
    if (command === 'Paste') return pasteFiles();
    if (command === 'Paste to Windows') {
      try {
        const result = await window.serverFileHub.downloadClipboardFiles();
        await reportTransfers(result, 'See Transfers for download status.');
      } catch (error) {
        window.serverFileHubUI.notify(error.message || 'Could not download the copied files.', 'error');
      }
      return;
    }
    if (command === 'Copy' || command === 'Cut') {
      if (!items.length || !items.every(item => ['file', 'directory'].includes(item.type))) return;
      try {
        const action = command === 'Copy' ? 'copy' : 'move';
        updateClipboard(await window.serverFileHub.stageFiles(action, items.map(itemPath)));
        window.serverFileHubUI.notify(t('{count} item(s) ready to {action}. Open a folder and press Ctrl+V.', {
          count: items.length, action: t(command === 'Copy' ? 'Copy' : 'Move')
        }), 'info');
      } catch (error) {
        window.serverFileHubUI.notify(error.message || 'Could not copy the selection.', 'error');
      }
      return;
    }
    if (command === 'Move') {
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

  function openGlobalSearch() {
    const dialog = document.getElementById('global-search');
    if (dialog.open) return;
    const form = dialog.querySelector('form');
    const results = document.getElementById('search-results');
    const summary = document.getElementById('search-status');
    const more = document.getElementById('search-more');
    const cancel = document.getElementById('search-cancel');
    const sort = document.getElementById('search-sort');
    let found = [];
    let request = 0;
    let lastStart = 0;
    const actions = ['Open', 'Download', 'Copy', 'Move', 'Rename', 'Delete'];

    async function act(item, command) {
      dialog.close();
      const parent = serverParentPath(item.path);
      if (!await loadDirectory(parent)) return;
      const actual = state.items.find(entry => entry.name === item.name && entry.type === item.type);
      if (!actual) {
        window.serverFileHubUI.notify('The result changed or no longer exists.', 'error');
        return;
      }
      state.query = '';
      document.getElementById('file-search').value = '';
      state.selection = new Set([actual.name]);
      state.anchorName = actual.name;
      render();
      await handleContextCommand(command);
    }

    function renderResults() {
      const fragment = document.createDocumentFragment();
      for (const item of model.sortItems(found, sort.value, 'asc')) {
        const row = document.createElement('article');
        const details = document.createElement('div');
        const name = document.createElement('strong');
        name.textContent = item.name;
        const meta = document.createElement('small');
        meta.textContent = `${item.path} • ${model.typeLabel(item)} • ${model.formatSize(item.size)} • ${model.formatModified(item.modifiedAt)}`;
        details.append(name, meta);
        const open = document.createElement('button');
        open.textContent = t('Open');
        open.className = 'preview-tool-button';
        open.onclick = () => act(item, 'Open');
        const menu = document.createElement('select');
        menu.setAttribute('aria-label', t('Actions for {name}', { name: item.name }));
        menu.add(new Option(t('Actions'), ''));
        for (const action of actions.slice(1)) {
          if (action !== 'Download' || item.type === 'file') menu.add(new Option(t(action), action));
        }
        menu.onchange = () => { if (menu.value) void act(item, menu.value); };
        row.append(details, open, menu);
        fragment.append(row);
      }
      results.replaceChildren(fragment);
    }

    async function search(query) {
      const id = ++request;
      if (query) {
        found = [];
        results.replaceChildren();
      }
      more.hidden = true;
      cancel.disabled = false;
      summary.textContent = t('Searching…');
      try {
        const page = await window.serverFileHub.searchFiles(query);
        if (id !== request || page.cancelled) return;
        found.push(...page.items);
        renderResults();
        more.hidden = !page.cursor;
        summary.textContent = found.length || page.cursor ? t('{count} results', { count: page.count }) : t('No results');
        if (page.truncated) summary.textContent += ' • ' + t('Limit reached');
        if (page.skipped) summary.textContent += ' • ' + t('{count} inaccessible', { count: page.skipped });
      } catch (error) {
        if (id === request) summary.textContent = t(error.message || 'Search failed.');
      } finally {
        if (id === request) cancel.disabled = more.hidden;
      }
    }
    form.onsubmit = event => {
      event.preventDefault();
      if (Date.now() - lastStart < 300) return;
      lastStart = Date.now();
      const data = form.elements;
      const query = { q: data.q.value.trim(), path: data.path.value, type: data.type.value,
        extension: data.extension.value.trim() };
      for (const key of ['minSize', 'maxSize']) {
        if (data[key].value !== '') query[key] = Number(data[key].value);
      }
      if (data.after.value) query.after = new Date(data.after.value + 'T00:00:00').getTime();
      if (data.before.value) query.before = new Date(data.before.value + 'T23:59:59.999').getTime();
      void search(query);
    };
    more.onclick = () => search(null);
    sort.onchange = renderResults;
    cancel.onclick = () => {
      request++;
      void window.serverFileHub.cancelSearch();
      cancel.disabled = true;
      more.hidden = true;
      summary.textContent = t('Search cancelled.');
    };
    document.getElementById('search-close').onclick = () => dialog.close();
    dialog.onclose = () => {
      request++;
      void window.serverFileHub.cancelSearch();
    };
    results.replaceChildren();
    summary.textContent = '';
    cancel.disabled = true;
    more.hidden = true;
    dialog.showModal();
    form.elements.q.focus();
  }

  function clearDropTarget() {
    highlighted?.classList.remove('is-drop-target');
    highlighted = null;
    dropHint.hidden = true;
    browserHelp.hidden = !dragProgress.hidden;
  }

  function endDrag() {
    clearDropTarget();
    dragGhost?.remove();
    dragGhost = null;
    dragged = null;
  }

  function dropTarget(element, copy = false) {
    if (state.operationPending || state.modalOperation || state.preview || state.pendingPath) return null;
    const target = element?.closest('[data-drop-directory]');
    if (!target || (!browser.contains(target) && !target.closest('#breadcrumbs, #location-tabs'))) return null;
    const directory = target.dataset.dropDirectory;
    if (dragged) {
      if (target === browser || state.currentPath !== dragged.directory || !dragged.items
          || dragged.items.some(item => model.isSameOrDescendant(itemPath(item), directory))) return null;
      return { target, directory, action: copy ? 'copy' : 'move' };
    }
    return { target, directory, action: 'upload' };
  }

  // A fast Windows gesture can finish before Chromium sends an HTML dragover.
  // Capture the pointer for server moves and resolve the actual target at release.
  browser.addEventListener('pointerdown', event => {
    if (atLocations() || event.button !== 0 || event.target.closest('[data-drag-file]')) return;
    const row = event.target.closest('[data-action="select-file"]');
    if (!row || !['file', 'directory'].includes(row.dataset.type)
        || state.operationPending || state.pendingPath || state.modalOperation) return;
    dragged = {
      id: event.pointerId, x: event.clientX, y: event.clientY,
      name: row.dataset.name, directory: state.currentPath, items: null
    };
    row.setPointerCapture(event.pointerId);
  });

  function pointerTarget(event) {
    if (!dragged.items) {
      if (Math.hypot(event.clientX - dragged.x, event.clientY - dragged.y) < 5) return null;
      suppressClick = true;
      closeContextMenu();
      if (!state.selection.has(dragged.name)) {
        state.selection = new Set([dragged.name]);
        state.anchorName = dragged.name;
      }
      updateSelectionView();
      dragged.items = selectedItems();
      if (dragged.items.some(item => !['file', 'directory'].includes(item.type))) {
        window.serverFileHubUI.notify('Only files and folders can be moved.', 'warning');
        endDrag();
        return null;
      }
    }
    return dropTarget(document.elementFromPoint(event.clientX, event.clientY), event.ctrlKey);
  }

  browser.addEventListener('pointermove', event => {
    if (dragged?.id !== event.pointerId) return;
    showDropTarget(pointerTarget(event));
    if (!dragged?.items) return;
    if (!dragGhost) {
      const item = dragged.items.find(entry => entry.name === dragged.name);
      dragGhost = document.createElement('div');
      dragGhost.id = 'drag-ghost';
      dragGhost.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.textContent = dragged.items.length > 1 ? t('{count} items', { count: dragged.items.length }) : item.name;
      dragGhost.append(createIcon(model.iconFor(item), 'text-accent', 'text-[20px]'), label);
      document.body.append(dragGhost);
    }
    dragGhost.style.left = `${Math.min(event.clientX + 14, window.innerWidth - dragGhost.offsetWidth)}px`;
    dragGhost.style.top = `${Math.min(event.clientY + 16, window.innerHeight - dragGhost.offsetHeight)}px`;
  });

  browser.addEventListener('pointerup', event => {
    if (dragged?.id !== event.pointerId) return;
    const drop = pointerTarget(event);
    const items = dragged?.items;
    endDrag();
    if (drop && items) void runTransfer(drop.action, drop.directory, items);
  });
  browser.addEventListener('pointercancel', endDrag);
  browser.addEventListener('lostpointercapture', endDrag);
  browser.addEventListener('dragstart', event => {
    suppressClick = true;
    closeContextMenu();
    if (!event.target.closest('[data-drag-file]')) event.preventDefault();
  });

  function showDropTarget(drop) {
    if (!drop) {
      clearDropTarget();
      return;
    }
    if (highlighted !== drop.target) {
      clearDropTarget();
      highlighted = drop.target;
      highlighted.classList.add('is-drop-target');
    }
    dropHint.textContent = t(drop.action === 'copy' ? 'Copy' : drop.action === 'move' ? 'Move' : 'Upload') + ' → ' + drop.directory;
    dropHint.hidden = false;
    browserHelp.hidden = true;
  }

  function showUploadTarget(event) {
    event.preventDefault();
    const drop = event.dataTransfer.types.includes('Files') && !dragged ? dropTarget(event.target) : null;
    event.dataTransfer.dropEffect = drop ? 'copy' : 'none';
    showDropTarget(drop);
  }
  browser.addEventListener('dragenter', showUploadTarget);
  browser.addEventListener('dragover', showUploadTarget);
  const locationTabs = document.getElementById('location-tabs');
  locationTabs.addEventListener('dragover', showUploadTarget);
  locationTabs.addEventListener('dragleave', clearDropTarget);
  locationTabs.addEventListener('drop', endDrag);

  browser.addEventListener('dragleave', event => {
    if (!browser.contains(event.relatedTarget)) clearDropTarget();
  });
  browser.addEventListener('drop', event => {
    event.preventDefault();
    suppressClick = true;
    endDrag();
  });
  document.addEventListener('dragend', endDrag);
  window.addEventListener('blur', endDrag);
  document.addEventListener('pointerdown', () => { suppressClick = false; }, true);
  for (const type of ['click', 'dblclick']) {
    document.addEventListener(type, event => {
      if (!suppressClick || !event.detail) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  }

  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest('dialog')) return;
    if (event.target.closest('[data-drag-file], #cancel-drag')) return;
    const header = event.target.closest('[data-sort-key]');
    if (header) {
      sortBy(header.dataset.sortKey);
      return;
    }

    const action = event.target.closest('[data-action]');
    if (action) {
      switch (action.dataset.action) {
        case 'global-search':
          openGlobalSearch();
          break;
        case 'navigate-path':
          if (state.preview || state.operationPending || state.modalOperation) return;
          if (action.dataset.parentEntry && event.detail > 1) return;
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
        case 'close-preview':
          void closePreview();
          break;
        case 'save-file':
          void savePreview();
          break;
        case 'retry-preview':
          void retryPreview();
          break;
        case 'reload-editor':
          void reloadTextFromServer();
          break;
        case 'download-preview-file':
          if (state.preview) void downloadFile(state.preview.path, state.preview.item.name);
          break;
        case 'preview-file-command':
          void handlePreviewFileCommand(action.dataset.command);
          break;
        case 'stay-in-editor':
          resolveUnsavedPrompt('stay');
          break;
        case 'discard-editor':
          resolveUnsavedPrompt('discard');
          break;
        case 'save-and-leave-editor':
          resolveUnsavedPrompt('save');
          break;
        case 'previous-image':
          imageStep(-1);
          break;
        case 'next-image':
          imageStep(1);
          break;
        case 'zoom-in':
          changeImageZoom(1.2);
          break;
        case 'zoom-out':
          changeImageZoom(1 / 1.2);
          break;
        case 'fit-image':
          updateImageFit();
          break;
        case 'actual-image':
          if (state.preview?.mode === 'image') {
            state.preview.fit = false;
            state.preview.zoom = 1;
            state.preview.offsetX = 0;
            state.preview.offsetY = 0;
            updateImageTransform();
          }
          break;
        case 'rotate-image-left':
          rotateImage(-90);
          break;
        case 'rotate-image-right':
          rotateImage(90);
          break;
        case 'upload':
          openOperationModal('upload');
          break;
        case 'select-file':
          selectFromElement(action, event);
          break;
        case 'console':
          closeContextMenu();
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
    if (event.isComposing || event.defaultPrevented) return;
    if (event.target instanceof Element && event.target.closest('dialog')) return;
    if (state.unsavedPrompt && event.key === 'Escape') {
      event.preventDefault();
      resolveUnsavedPrompt('stay');
      return;
    }
    if (state.modalOperation && event.key === 'Escape') {
      event.preventDefault();
      closeOperationModal();
      return;
    }
    if (state.preview && event.key === 'Escape') {
      event.preventDefault();
      void closePreview();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's'
        && state.preview?.mode === 'text') {
      event.preventDefault();
      void savePreview();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c'
        && state.preview?.mode === 'image') {
      event.preventDefault();
      if (!event.repeat) void copyPreviewImage();
      return;
    }
    if (state.preview) return;
    if (state.modalOperation && event.key === 'Enter') {
      event.preventDefault();
      void submitOperation();
      return;
    }
    if (event.target instanceof Element
        && event.target.closest('input, textarea, select, [contenteditable="true"]')) return;

    const key = event.key.toLowerCase();
    if (event.ctrlKey && !event.metaKey && !event.altKey && event.shiftKey && key === 'n') {
      event.preventDefault();
      if (!event.repeat) openOperationModal('create-directory');
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && key === 'a') {
      event.preventDefault();
      state.selection = model.selectVisibleItems(visibleItems());
      state.anchorName = null;
      updateSelectionView();
      return;
    }
    if (event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey
        && ['c', 'x', 'v', 'r'].includes(key)) {
      event.preventDefault();
      if (event.repeat || state.operationPending || state.pendingPath) return;
      closeContextMenu();
      if (key === 'r') void loadDirectory(state.currentPath);
      else void handleContextCommand({ c: 'Copy', x: 'Cut', v: 'Paste' }[key]);
      return;
    }
    if (event.key === 'Escape') {
      state.selection.clear();
      state.anchorName = null;
      closeContextMenu();
      updateSelectionView();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.shiftKey || (event.altKey && event.key !== 'ArrowLeft')) return;
    if (event.key === 'F2' || event.key === 'Delete') {
      event.preventDefault();
      if (!event.repeat && !state.pendingPath) {
        closeContextMenu();
        void handleContextCommand(event.key === 'F2' ? 'Rename' : 'Delete');
      }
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
      if (event.target.closest('button, a')) return;
      const header = event.target.closest('[data-sort-key]');
      if (header) {
        event.preventDefault();
        sortBy(header.dataset.sortKey);
        return;
      }
      const element = event.target.closest('[data-action="select-file"]');
      if (!element && event.key === 'Enter' && state.selection.size === 1) {
        event.preventDefault();
        if (!event.repeat) void handleContextCommand('Open');
        return;
      }
      if (element) {
        event.preventDefault();
        const item = state.items.find((entry) => entry.name === element.dataset.name);
        if (event.key === 'Enter' && item?.type === 'directory') {
          void loadDirectory(model.childPath(state.currentPath, item.name));
        } else if (event.key === 'Enter' && item?.type === 'file') {
          void openFile(item);
        } else {
          selectFromElement(element, event);
        }
      }
    }
  });

  document.addEventListener('dblclick', (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest('[data-drag-file]')) return;
    const element = event.target.closest('[data-action="select-file"]');
    if (!element) return;
    const item = state.items.find((entry) => entry.name === element.dataset.name);
    if (item?.type === 'directory') {
      void loadDirectory(model.childPath(state.currentPath, item.name));
    } else if (item?.type === 'file') void openFile(item);
  });

  document.addEventListener('contextmenu', (event) => {
    if (!(event.target instanceof Element)) return;
    const element = event.target.closest('[data-action="select-file"]');
    if (atLocations() && !element) return;
    if (!element && !event.target.closest('#file-browser')) return;
    event.preventDefault();
    openContextMenu(event, element);
  });

  document.getElementById('file-search').addEventListener('input', (event) => {
    state.query = event.target.value;
    render();
  });

  const editor = document.getElementById('editor-content');
  editor.addEventListener('input', () => {
    const preview = state.preview;
    if (!preview || preview.mode !== 'text' || preview.readOnly) return;
    preview.content = editor.value;
    preview.dirty = preview.content !== preview.originalContent;
    renderPreview();
  });
  editor.addEventListener('scroll', () => {
    const highlight = document.getElementById('editor-highlight');
    highlight.scrollTop = editor.scrollTop;
    highlight.scrollLeft = editor.scrollLeft;
  });

  const imageViewport = document.getElementById('image-viewport');
  imageViewport.addEventListener('wheel', (event) => {
    if (state.preview?.mode !== 'image') return;
    event.preventDefault();
    if (!event.deltaY) return;
    const steps = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? event.deltaY / 100 : event.deltaY;
    changeImageZoom(1.2 ** -Math.max(-3, Math.min(3, steps)), event);
  }, { passive: false });
  let imageDrag = null;
  imageViewport.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || state.preview?.mode !== 'image') return;
    imageDrag = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      offsetX: state.preview.offsetX,
      offsetY: state.preview.offsetY
    };
    imageViewport.setPointerCapture(event.pointerId);
    imageViewport.classList.add('is-dragging');
  });
  imageViewport.addEventListener('pointermove', (event) => {
    if (!imageDrag || imageDrag.pointerId !== event.pointerId || !state.preview) return;
    state.preview.offsetX = imageDrag.offsetX + event.clientX - imageDrag.x;
    state.preview.offsetY = imageDrag.offsetY + event.clientY - imageDrag.y;
    updateImageTransform();
  });
  const finishImageDrag = (event) => {
    if (imageDrag && imageDrag.pointerId === event.pointerId) imageDrag = null;
    imageViewport.classList.remove('is-dragging');
  };
  imageViewport.addEventListener('pointerup', finishImageDrag);
  imageViewport.addEventListener('pointercancel', finishImageDrag);
  window.addEventListener('resize', () => {
    if (state.preview?.mode === 'image' && state.preview.fit) updateImageFit();
  });
  window.serverFileHubUI.setNavigationGuard(() => canLeavePreview());
  window.addEventListener('beforeunload', (event) => {
    if (!state.preview?.dirty) return;
    event.preventDefault();
    event.returnValue = '';
  });

  window.serverFileHubUI.initPage('files').then(async ({ active, status }) => {
    if (active) {
      setView(state.view);
      void refreshClipboard();
      const directory = status?.rememberDirectory ? status.filesDirectory : '/';
      const loading = loadDirectory(directory);
      window.serverFileHub.onTransfersChanged(handleTransferSnapshot);
      void window.serverFileHub.getTransfers().then(handleTransferSnapshot).catch(() => {
        window.serverFileHubUI.notify('Could not read transfer status.', 'error');
      });
      if (!await loading && directory !== '/' && state.requestId === 1
          && window.serverFileHubUI.getState().connectionStatus === 'connected') {
        await loadDirectory('/');
      }
    }
  }).catch(() => window.serverFileHubUI.notify('Could not verify the active connection.', 'error'));
})();
