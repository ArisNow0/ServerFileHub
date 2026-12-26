(() => {
  const t = (key, values) => globalThis.serverFileHubI18n?.t(key, values) || key;
  function normalizePath(input) {
    if (typeof input !== 'string' || input.length > 4096 || /[\0-\x1f\x7f]/.test(input)) {
      throw new TypeError('Invalid directory path.');
    }
    const normalized = input.replace(/\\/g, '/');
    if (!normalized.startsWith('/') || normalized.startsWith('//') || /^[A-Za-z]:/.test(normalized)) {
      throw new TypeError('Invalid directory path.');
    }

    const segments = normalized.split('/').filter((segment) => segment && segment !== '.');
    if (segments.includes('..')) throw new TypeError('Invalid directory path.');
    return segments.length ? `/${segments.join('/')}` : '/';
  }

  function childPath(parentPath, name) {
    const parent = normalizePath(parentPath);
    if (typeof name !== 'string' || !name || name === '.' || name === '..'
        || /[\\/\0-\x1f\x7f]/.test(name)) {
      throw new TypeError('Invalid file name.');
    }
    return parent === '/' ? `/${name}` : `${parent}/${name}`;
  }

  function isSameOrDescendant(sourcePath, destinationPath) {
    const source = normalizePath(sourcePath);
    const destination = normalizePath(destinationPath);
    return destination === source
      || destination.startsWith(source === '/' ? '/' : `${source}/`);
  }

  function rootLabel(serverInfo) {
    if (serverInfo?.locations?.length) return t('Locations');
    const root = serverInfo?.rootDir;
    if (typeof root !== 'string' || !root) return t('Server');
    if (root === '/') return serverInfo.platform === 'linux' ? 'Linux' : t('Root');
    const path = serverInfo.platform === 'win32' ? root.replace(/\\/g, '/') : root;
    const name = path.replace(/\/+$/, '').split('/').pop();
    return name || t('Root');
  }

  function breadcrumbs(directoryPath, serverInfo) {
    const normalized = normalizePath(directoryPath);
    const result = [{ name: rootLabel(serverInfo), path: '/' }];
    if (normalized === '/') return result;
    let currentPath = '';
    for (const name of normalized.slice(1).split('/')) {
      currentPath += `/${name}`;
      const disk = serverInfo?.platform === 'win32' && /^[A-Za-z]$/.test(name)
        && serverInfo.locations?.some(item => item.disk && item.name === name && currentPath === '/' + name);
      result.push({ name: disk ? name + ':' : name, path: currentPath });
    }
    return result;
  }

  function searchItems(items, query) {
    const needle = String(query || '').trim().toLowerCase();
    return needle ? items.filter((item) => item.name.toLowerCase().includes(needle)) : items.slice();
  }

  function compareNames(left, right) {
    return left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' });
  }

  function compareNullable(left, right, compare) {
    if (left == null && right == null) return 0;
    if (left == null) return 1;
    if (right == null) return -1;
    return compare(left, right);
  }

  function sortItems(items, key = 'name', direction = 'asc') {
    const supportedKeys = new Set(['name', 'type', 'size', 'modifiedAt']);
    if (!supportedKeys.has(key)) throw new TypeError('Unsupported sort key.');
    const multiplier = direction === 'desc' ? -1 : 1;
    return items.slice().sort((left, right) => {
      const leftDirectory = left.type === 'directory';
      const rightDirectory = right.type === 'directory';
      if (leftDirectory !== rightDirectory) return leftDirectory ? -1 : 1;

      let comparison = 0;
      if (key === 'name') {
        comparison = compareNames(left, right);
      } else if (key === 'type') {
        comparison = String(left.type).localeCompare(String(right.type), undefined, { sensitivity: 'base' });
      } else if (key === 'size') {
        if ((left.size == null) !== (right.size == null)) return left.size == null ? 1 : -1;
        comparison = compareNullable(left.size, right.size, (a, b) => a - b);
      } else {
        const leftDate = left.modifiedAt ? Date.parse(left.modifiedAt) : null;
        const rightDate = right.modifiedAt ? Date.parse(right.modifiedAt) : null;
        const validLeftDate = Number.isFinite(leftDate) ? leftDate : null;
        const validRightDate = Number.isFinite(rightDate) ? rightDate : null;
        if ((validLeftDate === null) !== (validRightDate === null)) {
          return validLeftDate === null ? 1 : -1;
        }
        comparison = compareNullable(
          validLeftDate,
          validRightDate,
          (a, b) => a - b
        );
      }

      if (comparison === 0) return compareNames(left, right);
      return comparison * multiplier;
    });
  }

  function selectItem(currentSelection, name, visibleNames, modifiers = {}, anchorName = null) {
    const selection = new Set(currentSelection);
    let nextAnchor = name;

    if (modifiers.shiftKey) {
      const anchorIndex = visibleNames.indexOf(anchorName);
      const targetIndex = visibleNames.indexOf(name);
      const start = anchorIndex < 0 ? targetIndex : Math.min(anchorIndex, targetIndex);
      const end = anchorIndex < 0 ? targetIndex : Math.max(anchorIndex, targetIndex);
      if (!modifiers.ctrlKey) selection.clear();
      for (const visibleName of visibleNames.slice(start, end + 1)) selection.add(visibleName);
      nextAnchor = anchorIndex < 0 ? name : anchorName;
    } else if (modifiers.ctrlKey) {
      if (selection.has(name)) selection.delete(name);
      else selection.add(name);
    } else {
      selection.clear();
      selection.add(name);
    }

    return { selection, anchorName: nextAnchor };
  }

  function selectVisibleItems(items) {
    return new Set(items.map((item) => item.name));
  }

  function formatSize(size) {
    if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return '—';
    if (size < 1024) return `${size} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let value = size;
    let unit = '';
    for (const nextUnit of units) {
      value /= 1024;
      unit = nextUnit;
      if (value < 1024 || nextUnit === units[units.length - 1]) break;
    }
    return `${value.toFixed(value >= 10 ? 0 : 1)} ${unit}`;
  }

  function formatModified(value) {
    if (typeof value !== 'string') return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? '—'
      : new Intl.DateTimeFormat(globalThis.document?.documentElement.lang, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
  }

  function renameCaretPosition(item) {
    const dot = item.name.lastIndexOf('.');
    return item.type === 'file' && dot > 0 && dot < item.name.length - 1
      ? dot : item.name.length;
  }

  function typeLabel(item) {
    if (item.type === 'directory') return t('Folder');
    if (item.type === 'symlink') return t('Symbolic link');
    return typeof item.extension === 'string' && item.extension
      ? globalThis.serverFileHubI18n?.t('File ({extension})', { extension: item.extension }) || `File (${item.extension})`
      : t('File');
  }

  function iconFor(item) {
    if (item.type === 'directory') return 'folder';
    if (item.type === 'symlink') return 'link';
    const extension = typeof item.extension === 'string' ? item.extension.toLowerCase() : '';
    if (['.zip', '.tar', '.gz', '.tgz', '.7z', '.rar'].includes(extension)) return 'folder_zip';
    if (['.js', '.mjs', '.cjs', '.ts', '.py', '.json'].includes(extension)) return 'code';
    if (['.env', '.ini', '.conf', '.yaml', '.yml', '.toml'].includes(extension)) return 'tune';
    if (['.log', '.txt', '.md'].includes(extension)) return 'article';
    return 'description';
  }

  const model = Object.freeze({
    normalizePath,
    childPath,
    isSameOrDescendant,
    breadcrumbs,
    searchItems,
    sortItems,
    selectItem,
    selectVisibleItems,
    formatSize,
    formatModified,
    renameCaretPosition,
    typeLabel,
    iconFor
  });

  if (typeof module !== 'undefined' && module.exports) module.exports = model;
  if (typeof window !== 'undefined') window.serverFileHubFileModel = model;
})();
