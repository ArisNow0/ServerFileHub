const os = require('node:os');
const fs = require('node:fs/promises');
const { setTimeout: delay } = require('node:timers/promises');

async function readLinuxFile(file) {
  if (process.platform !== 'linux') return '';
  return fs.readFile(file, 'utf8').catch(() => '');
}

function networkCounters(text) {
  let received = 0;
  let sent = 0;
  let interfaces = 0;
  for (const line of text.split('\n')) {
    const separator = line.lastIndexOf(':');
    if (separator < 0 || line.slice(0, separator).trim() === 'lo') continue;
    const fields = line.slice(separator + 1).trim().split(/\s+/);
    const rx = Number(fields[0]);
    const tx = Number(fields[8]);
    if (!Number.isSafeInteger(rx) || !Number.isSafeInteger(tx) || rx < 0 || tx < 0) continue;
    received += rx;
    sent += tx;
    interfaces++;
  }
  return interfaces ? { received, sent } : null;
}

// Windows exposes byte counters on each socket. Keep only totals for closed connections.
function trackApiTraffic(app) {
  const sockets = new Set();
  let received = 0;
  let sent = 0;
  app.use((req, res, next) => {
    const socket = req.socket;
    if (!sockets.has(socket)) {
      sockets.add(socket);
      socket.once('close', () => {
        sockets.delete(socket);
        received += socket.bytesRead;
        sent += socket.bytesWritten;
      });
    }
    next();
  });
  return () => {
    const counters = { received, sent };
    for (const socket of sockets) {
      counters.received += socket.bytesRead;
      counters.sent += socket.bytesWritten;
    }
    return counters;
  };
}

async function sample(apiTraffic) {
  const network = apiTraffic ? apiTraffic() : networkCounters(await readLinuxFile('/proc/net/dev'));
  const cpus = os.cpus();
  let total = 0;
  let idle = 0;
  for (const { times } of cpus) {
    total += times.user + times.nice + times.sys + times.idle + times.irq;
    idle += times.idle;
  }
  return { time: performance.now(), cpus, total, idle, network };
}

function rates(previous, current) {
  const result = {};
  const total = current.total - previous.total;
  const idle = current.idle - previous.idle;
  if (total > 0 && idle >= 0 && idle <= total && previous.cpus.length === current.cpus.length) {
    result.cpuPercent = 100 * (total - idle) / total;
  }
  const seconds = (current.time - previous.time) / 1000;
  if (seconds > 0 && current.network && previous.network) {
    const received = current.network.received - previous.network.received;
    const sent = current.network.sent - previous.network.sent;
    if (received >= 0 && sent >= 0) {
      result.inbound = Math.round(received / seconds);
      result.outbound = Math.round(sent / seconds);
    }
  }
  return result;
}

async function diskUsage(rootDir) {
  const stat = await fs.statfs(rootDir).catch(() => null);
  if (!stat || stat.blocks <= 0 || stat.bsize <= 0) return {};
  return {
    diskTotal: stat.blocks * stat.bsize,
    diskUsed: (stat.blocks - stat.bfree) * stat.bsize,
    diskAvailable: stat.bavail * stat.bsize
  };
}

function createServerOverview(rootDir, app) {
  const apiTraffic = process.platform === 'win32' ? trackApiTraffic(app) : null;
  let osVersion;
  let previous;
  let pending;
  let cached;
  async function collect() {
    const [memory, release, disk] = await Promise.all([
      readLinuxFile('/proc/meminfo'),
      osVersion ? '' : readLinuxFile('/etc/os-release'),
      diskUsage(rootDir)
    ]);
    if (!previous || performance.now() - previous.time > 30000) {
      previous = await sample(apiTraffic);
      await delay(300);
    }
    const current = await sample(apiTraffic);
    const usage = rates(previous, current);
    previous = current;
    const available = /^MemAvailable:\s+(\d+)\s+kB/m.exec(memory);
    osVersion ||= /^PRETTY_NAME=(.+)$/m.exec(release)?.[1].replace(/^"|"$/g, '') || os.version();
    const free = os.freemem();
    cached = {
      hostname: os.hostname(),
      osVersion,
      kernel: os.release(),
      systemUptime: os.uptime(),
      cpuModel: current.cpus[0]?.model,
      cpuCores: current.cpus.length,
      loadAverage: process.platform === 'win32' ? undefined : os.loadavg(),
      ramTotal: os.totalmem(),
      ramFree: free,
      ramAvailable: available ? Number(available[1]) * 1024 : free,
      networkScope: apiTraffic ? 'api' : 'host',
      ...disk,
      ...usage
    };
    return cached;
  }
  return async () => {
    if (pending) return pending;
    if (cached && performance.now() - previous.time < 1000) return cached;
    pending = collect().finally(() => { pending = null; });
    return pending;
  };
}

module.exports = { createServerOverview };
