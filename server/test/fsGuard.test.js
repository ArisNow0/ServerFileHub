const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveSafePath, isPathInsideRoot, PathAccessError } = require('../src/lib/fsGuard');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sfh-fsguard-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

test('resolves relative and nested paths inside the root', () => {
  fs.mkdirSync(path.join(root, 'nested'), { recursive: true });
  assert.equal(resolveSafePath(root, 'file.txt'), path.join(root, 'file.txt'));
  assert.equal(resolveSafePath(root, 'nested/file.txt'), path.join(root, 'nested', 'file.txt'));
  assert.equal(resolveSafePath(root, 'nested\\file.txt'), path.join(root, 'nested', 'file.txt'));
});

test('rejects traversal and absolute paths outside the root', () => {
  assert.throws(() => resolveSafePath(root, '../outside.txt'), PathAccessError);
  assert.throws(() => resolveSafePath(root, 'nested/../../outside.txt'), PathAccessError);
  assert.throws(() => resolveSafePath(root, path.join(path.dirname(root), 'outside.txt')), PathAccessError);
  assert.throws(() => resolveSafePath(root, 'C:\\outside.txt'), PathAccessError);
});

test('allows absolute paths inside the root', () => {
  assert.equal(resolveSafePath(root, path.join(root, 'inside.txt')), path.join(root, 'inside.txt'));
});

test('rejects symlinks that escape the root', (t) => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'sfh-outside-'));
  const link = path.join(root, 'outside-link');
  try {
    try {
      fs.symlinkSync(outside, link, 'dir');
    } catch (error) {
      if (error.code === 'EPERM') {
        t.skip('Creating symbolic links requires OS permissions');
        return;
      }
      throw error;
    }
    assert.throws(() => resolveSafePath(root, 'outside-link/file.txt'), PathAccessError);
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('allows symlinks that remain inside and supports missing tails', (t) => {
  fs.mkdirSync(path.join(root, 'target'), { recursive: true });
  const link = path.join(root, 'inside-link');
  try {
    try {
      fs.symlinkSync(path.join(root, 'target'), link, 'dir');
    } catch (error) {
      if (error.code === 'EPERM') {
        t.skip('Creating symbolic links requires OS permissions');
        return;
      }
      throw error;
    }
    assert.equal(resolveSafePath(root, 'inside-link/new/file.txt'), path.join(root, 'inside-link', 'new', 'file.txt'));
  } finally {
    fs.rmSync(link, { force: true });
  }
  assert.equal(isPathInsideRoot(root, 'missing/child.txt'), true);
});

test('forbids the root itself for destructive operations', () => {
  assert.throws(() => resolveSafePath(root, '.', { allowRoot: false }), PathAccessError);
  assert.throws(() => resolveSafePath(root, '/', { allowRoot: false }), PathAccessError);
});
