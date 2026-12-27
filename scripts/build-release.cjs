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

function archive(target, filename, pack) {
  fs.mkdirSync(target.output, { recursive: true });
  const destination = path.join(target.output, filename);
  const temporary = destination + '.tmp';
  try {
    pack(temporary);
    fs.renameSync(temporary, destination);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  console.log(`Created ${destination} (${fs.statSync(destination).size} bytes)`);
}

function packClient(folder, destination) {
  // A leading "./" entry from tar.exe can hide every file in Windows Explorer.
  const command = `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [System.IO.Compression.ZipFile]
    $zip::CreateFromDirectory($env:SFH_BUILD_FOLDER, $env:SFH_BUILD_ZIP)
    $archive = $zip::OpenRead($env:SFH_BUILD_ZIP)
    try {
      foreach ($name in 'ServerFileHub.exe', 'resources/app.asar') {
        $entry = $archive.GetEntry($name)
        if (!$entry) { $entry = $archive.GetEntry($name.Replace('/', '\\')) }
        if (!$entry -or !$entry.Length) { throw "Missing or empty entry: $name" }
      }
      Write-Host "Verified $($archive.Entries.Count) ZIP entries."
    } finally {
      $archive.Dispose()
    }
  `;
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    env: { ...process.env, SFH_BUILD_FOLDER: folder, SFH_BUILD_ZIP: destination },
    stdio: 'inherit'
  });
}

function packLinuxClient(folder, destination, tar) {
  const executable = 'serverfilehub';
  const prefix = path.basename(destination, '.tar.gz.tmp');
  const binary = path.join(folder, executable);
  const fd = fs.openSync(binary, 'r');
  try {
    const header = Buffer.alloc(20);
    fs.readSync(fd, header, 0, header.length, 0);
    if (header.toString('hex', 0, 5) !== '7f454c4602' || header.readUInt16LE(18) !== 62) {
      throw new Error('Expected a Linux x64 executable.');
    }
  } finally {
    fs.closeSync(fd);
  }

  // Windows does not preserve the executable bits of Electron's Linux binaries.
  const executables = new Set([executable, 'chrome-sandbox', 'chrome_crashpad_handler']);
  tar.create({
    cwd: folder, file: destination, prefix, gzip: true, portable: true, strict: true, sync: true,
    onWriteEntry(entry) {
      if (executables.has(entry.path)) entry.stat.mode |= 0o111;
    }
  }, fs.readdirSync(folder));
  const required = new Set([...executables, 'resources/app.asar']);
  tar.list({
    file: destination, sync: true, strict: true,
    onReadEntry(entry) {
      if (!entry.path.startsWith(prefix + '/')) return;
      const name = entry.path.slice(prefix.length + 1);
      if (entry.size && (!executables.has(name) || (entry.mode & 0o111))) required.delete(name);
    }
  });
  if (required.size) throw new Error('Missing or non-executable Linux archive entries: ' + [...required].join(', '));
}

function buildClient(client) {
  const folder = path.join(root, 'client');
  const builder = path.join(folder, 'node_modules/electron-builder/cli.js');
  if (!fs.existsSync(builder)) throw new Error('Missing electron-builder. Run pnpm install --frozen-lockfile first.');
  const tar = require('tar');
  const previous = client.pkg.version;
  if (previous !== client.version) writeJson(client.manifest, { ...client.pkg, version: client.version });
  try {
    for (const script of ['build', 'build:linux']) {
      execFileSync('cmd.exe', ['/d', '/c', 'npm.cmd run ' + script], {
        cwd: folder, stdio: 'inherit'
      });
    }
    const name = `ServerFileHub-client-${client.version}`;
    archive(client, `${name}-win-x64.zip`, destination => {
      packClient(path.join(folder, 'dist/win-unpacked'), destination);
    });
    archive(client, `${name}-linux-x64.tar.gz`, destination => {
      packLinuxClient(path.join(folder, 'dist/linux-unpacked'), destination, tar);
    });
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
    const files = [
      'src', '.env.example', 'package.json', 'package-lock.json', 'INSTALL.md',
      'install-autostart.ps1', 'uninstall-autostart.ps1', 'run-autostart.ps1',
      'install-autostart.sh', 'uninstall-autostart.sh'
    ];
    fs.cpSync(path.join(folder, 'src'), path.join(stage, 'src'), {
      recursive: true,
      filter: file => fs.lstatSync(file).isDirectory() || file.endsWith('.js')
    });
    for (const file of [
      '.env.example', 'install-autostart.ps1', 'uninstall-autostart.ps1', 'run-autostart.ps1',
      'install-autostart.sh', 'uninstall-autostart.sh'
    ]) {
      fs.copyFileSync(path.join(folder, file), path.join(stage, file));
    }
    fs.copyFileSync(path.join(root, 'docs/INSTALL.md'), path.join(stage, 'INSTALL.md'));
    writeJson(path.join(stage, 'package.json'), { ...server.pkg, version: server.version });
    writeJson(path.join(stage, 'package-lock.json'), lock);
    archive(server, `ServerFileHub-server-${server.version}.tar.gz`, destination => {
      execFileSync('tar.exe', ['-czf', destination, '-C', stage, ...files], { stdio: 'inherit' });
    });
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
