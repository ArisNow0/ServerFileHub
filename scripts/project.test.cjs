const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const json = (name) => JSON.parse(read(name));

test('workspace contains both component packages', () => {
  const workspace = read('pnpm-workspace.yaml');
  assert.match(workspace, /- server/);
  assert.match(workspace, /- client/);
  assert.equal(json('server/package.json').name, 'server-file-hub-server');
  assert.equal(json('client/package.json').name, 'server-file-hub-client');
});

test('package manifests declare the requested toolchain', () => {
  const server = json('server/package.json');
  const client = json('client/package.json');
  for (const name of ['express', 'dotenv', 'helmet']) assert.ok(server.dependencies[name]);
  assert.ok(server.devDependencies.supertest);
  for (const name of ['electron', 'electron-builder']) assert.ok(client.devDependencies[name]);
  assert.equal(client.main, 'main.js');
});

test('configuration example and project documentation exist', () => {
  for (const file of ['server/.env.example', 'README.md', 'docs/API.md', 'docs/INSTALL.md', 'docs/DEVELOPMENT.md']) {
    assert.ok(read(file).trim(), file);
  }
  assert.match(read('server/.env.example'), /^PORT=\d+/m);
  assert.match(read('server/.env.example'), /^ROOT_DIR=.+/m);
});
