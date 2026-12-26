const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const releases = path.join(root, 'Releases');
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function readJson(filename) {
  return JSON.parse(fs.readFileSync(filename, 'utf8'));
}

function writeJson(filename, value) {
  fs.writeFileSync(filename, JSON.stringify(value, null, 2) + '\n');
}

function target(component, requested) {
  if (requested === '-') return null;
  const manifest = path.join(root, component, 'package.json');
  const pkg = readJson(manifest);
  const version = requested || pkg.version;
  if (!versionPattern.test(version) || version.split('.').some(n => !Number.isSafeInteger(Number(n)))) {
    throw new Error(`Invalid ${component} version: ${version}. Use X.Y.Z.`);
  }
  return { manifest, pkg, version, output: path.join(releases, component, 'v' + version) };
}

function archive(folder, target, filename, options, files) {
  fs.mkdirSync(target.output, { recursive: true });
  const destination = path.join(target.output, filename);
  const temporary = destination + '.tmp';
  try {
    execFileSync('tar.exe', [...options, temporary, '-C', folder, ...files], { stdio: 'inherit' });
    fs.renameSync(temporary, destination);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  console.log(`Created ${destination}`);
}

function buildClient(client) {
  const folder = path.join(root, 'client');
  const builder = path.join(folder, 'node_modules/electron-builder/cli.js');
  if (!fs.existsSync(builder)) throw new Error('Run pnpm install --frozen-lockfile first.');
  const previous = client.pkg.version;
  if (previous !== client.version) writeJson(client.manifest, { ...client.pkg, version: client.version });
  try {
    execFileSync('cmd.exe', ['/d', '/c', 'pnpm.cmd --filter server-file-hub-client build'], {
      cwd: root, stdio: 'inherit'
    });
    const built = path.join(folder, 'dist/win-unpacked');
    if (!fs.existsSync(path.join(built, 'ServerFileHub.exe'))) throw new Error('Missing client executable.');
    archive(built, client, `ServerFileHub-client-${client.version}-win-x64.zip`, ['--format', 'zip', '-cf'], ['.']);
  } catch (error) {
    if (previous !== client.version) writeJson(client.manifest, client.pkg);
    throw error;
  }
}

function buildServer(server) {
  const folder = path.join(root, 'server');
  const lockPath = path.join(folder, 'package-lock.json');
  const lock = readJson(lockPath);
  if (Object.values(lock.packages).some(entry => entry.link || entry.resolved?.startsWith('file:'))) {
    throw new Error('The server lockfile contains local dependencies. Generate it in a standalone server directory.');
  }
  lock.version = lock.packages[''].version = server.version;
  const stage = fs.mkdtempSync(path.join(releases, 'server-'));
  try {
    const files = ['src', '.env.example', 'package.json', 'package-lock.json', 'INSTALL.md'];
    fs.cpSync(path.join(folder, 'src'), path.join(stage, 'src'), {
      recursive: true,
      filter: file => fs.lstatSync(file).isDirectory() || file.endsWith('.js')
    });
    fs.copyFileSync(path.join(folder, '.env.example'), path.join(stage, '.env.example'));
    fs.copyFileSync(path.join(root, 'docs/INSTALL.md'), path.join(stage, 'INSTALL.md'));
    writeJson(path.join(stage, 'package.json'), { ...server.pkg, version: server.version });
    writeJson(path.join(stage, 'package-lock.json'), lock);
    archive(stage, server, `ServerFileHub-server-${server.version}.tar.gz`, ['-czf'], files);
    if (server.pkg.version !== server.version) {
      writeJson(server.manifest, { ...server.pkg, version: server.version });
      writeJson(lockPath, lock);
    }
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

try {
  const args = process.argv.slice(2);
  const client = target('client', args[0] || process.env.SFH_CLIENT_VERSION);
  const server = target('server', args[1] || process.env.SFH_SERVER_VERSION);
  if (args.length > 2 || (!client && !server)) throw new Error('Usage: build.bat [client-version] [server-version]');
  fs.mkdirSync(releases, { recursive: true });
  if (client) buildClient(client);
  if (server) buildServer(server);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
