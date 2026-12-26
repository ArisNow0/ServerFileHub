(() => {
  const textTypes = Object.freeze({
    '.txt': { language: 'plain', label: 'Plain Text' },
    '.md': { language: 'markdown', label: 'Markdown' },
    '.json': { language: 'json', label: 'JSON' },
    '.js': { language: 'javascript', label: 'JavaScript' },
    '.ts': { language: 'typescript', label: 'TypeScript' },
    '.html': { language: 'markup', label: 'HTML' },
    '.css': { language: 'css', label: 'CSS' },
    '.py': { language: 'python', label: 'Python' },
    '.c': { language: 'c', label: 'C' },
    '.cpp': { language: 'cpp', label: 'C++' },
    '.h': { language: 'c', label: 'C / C++ Header' },
    '.xml': { language: 'markup', label: 'XML' },
    '.yaml': { language: 'yaml', label: 'YAML' },
    '.yml': { language: 'yaml', label: 'YAML' },
    '.ini': { language: 'ini', label: 'INI' },
    '.log': { language: 'plain', label: 'Log' }
  });
  const imageTypes = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg']);

  function classifyFile(name) {
    const extension = typeof name === 'string'
      ? name.slice(name.lastIndexOf('.')).toLowerCase()
      : '';
    if (Object.hasOwn(textTypes, extension)) {
      return { kind: 'text', ...textTypes[extension] };
    }
    if (imageTypes.has(extension)) return { kind: 'image' };
    return { kind: 'unknown' };
  }

  function createUnsavedChangesGuard({ isDirty, ask, save }) {
    if (typeof isDirty !== 'function' || typeof ask !== 'function' || typeof save !== 'function') {
      throw new TypeError('The unsaved-changes guard requires state, prompt, and save callbacks.');
    }
    return async () => {
      if (!isDirty()) return true;
      const choice = await ask();
      if (choice === 'discard') return true;
      if (choice === 'save') return save();
      return false;
    };
  }

  const model = Object.freeze({ classifyFile, createUnsavedChangesGuard });
  if (typeof module !== 'undefined' && module.exports) module.exports = model;
  if (typeof window !== 'undefined') window.serverFileHubFilePreviewModel = model;
})();
