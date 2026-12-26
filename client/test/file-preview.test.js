const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const {
  classifyFile,
  createUnsavedChangesGuard
} = require('../src/renderer/scripts/file-preview-model');

test('file types select text languages, image preview, or download fallback', () => {
  assert.deepEqual(classifyFile('settings.JSON'), {
    kind: 'text',
    language: 'json',
    label: 'JSON'
  });
  assert.deepEqual(classifyFile('server.ts'), {
    kind: 'text',
    language: 'typescript',
    label: 'TypeScript'
  });
  assert.deepEqual(classifyFile('photo.webp'), { kind: 'image' });
  assert.deepEqual(classifyFile('archive.tar'), { kind: 'unknown' });
});

test('unsaved changes require save, discard, or an explicit stay choice', async () => {
  let dirty = true;
  let choice = 'stay';
  let saves = 0;
  const guard = createUnsavedChangesGuard({
    isDirty: () => dirty,
    ask: async () => choice,
    save: async () => {
      saves += 1;
      dirty = false;
      return true;
    }
  });

  assert.equal(await guard(), false);
  choice = 'discard';
  assert.equal(await guard(), true);
  assert.equal(dirty, true);

  choice = 'save';
  assert.equal(await guard(), true);
  assert.equal(dirty, false);
  assert.equal(saves, 1);
  assert.equal(await guard(), true);
});

test('a failed save keeps navigation blocked', async () => {
  const guard = createUnsavedChangesGuard({
    isDirty: () => true,
    ask: async () => 'save',
    save: async () => false
  });
  assert.equal(await guard(), false);
});

test('loaded Prism grammars highlight code without leaving file markup executable', () => {
  const componentDirectory = path.resolve(__dirname, '../node_modules/prismjs/components');
  const components = [
    'prism-core.min.js',
    'prism-clike.min.js',
    'prism-markup.min.js',
    'prism-css.min.js',
    'prism-javascript.min.js',
    'prism-typescript.min.js',
    'prism-json.min.js',
    'prism-python.min.js',
    'prism-markdown.min.js',
    'prism-yaml.min.js',
    'prism-c.min.js',
    'prism-cpp.min.js',
    'prism-ini.min.js'
  ];
  const context = { console, setTimeout, clearTimeout };
  context.window = context;
  context.self = context;
  vm.createContext(context);
  for (const component of components) {
    vm.runInContext(
      fs.readFileSync(path.join(componentDirectory, component), 'utf8'),
      context,
      { filename: component }
    );
  }

  const languages = ['json', 'javascript', 'typescript', 'markup', 'css', 'python', 'markdown', 'yaml', 'c', 'cpp', 'ini'];
  for (const language of languages) {
    assert.ok(context.Prism.languages[language], `missing ${language} grammar`);
    assert.equal(typeof context.Prism.highlight('const value = 1;', context.Prism.languages[language], language), 'string');
  }
  const highlighted = context.Prism.highlight(
    '<script>alert(1)</script>',
    context.Prism.languages.javascript,
    'javascript'
  );
  assert.doesNotMatch(highlighted, /<\/?script/i);
  assert.match(highlighted, /&lt;/i);
});
