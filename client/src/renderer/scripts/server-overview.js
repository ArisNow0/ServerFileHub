(() => {
  const { t } = window.serverFileHubI18n;
  const notAvailable = 'Not available';
  const refreshButton = document.querySelector('[data-action="refresh-server-info"]');
  const refreshStatus = document.getElementById('overview-refresh-status');
  let refreshPending = false;
  const ramHistory = [];

  function drawRam() {
    const canvas = document.getElementById('ram-history');
    const { width, height } = canvas.getBoundingClientRect();
    const scale = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    ctx.strokeStyle = '#32353c';
    for (const y of [0, height / 2, height]) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
    if (!ramHistory.length) return;
    const points = ramHistory.map((value, index) => ({
      x: width * (23 - ramHistory.length + index + 1) / 23,
      y: height - 2 - value * (height - 4) / 100
    }));
    const path = new Path2D();
    path.moveTo(points[0].x, points[0].y);
    for (const point of points.slice(1)) path.lineTo(point.x, point.y);
    const fill = new Path2D(path);
    fill.lineTo(width, height);
    fill.lineTo(points[0].x, height);
    fill.closePath();
    const gradient = ctx.createLinearGradient(0, 0, 0, height);
    gradient.addColorStop(0, '#64dba070');
    gradient.addColorStop(1, '#64dba005');
    ctx.fillStyle = gradient;
    ctx.fill(fill);
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#64dba0';
    ctx.stroke(path);
    ctx.fillStyle = '#64dba0';
    ctx.beginPath();
    ctx.arc(width - 3, points.at(-1).y, 3, 0, 2 * Math.PI);
    ctx.fill();
  }

  function setValue(id, value) {
    const element = document.getElementById(id);
    if (element) element.textContent = typeof value === 'string' && value.trim()
      ? value
      : t(notAvailable);
  }

  function formatUptime(value) {
    if (!Number.isFinite(value) || value < 0) return notAvailable;
    if (value < 60) return t('{seconds}s', { seconds: Math.floor(value) });
    const totalMinutes = Math.floor(value / 60);
    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    const minutes = totalMinutes % 60;
    return t('{days}d {hours}h {minutes}m', { days, hours, minutes });
  }

  function formatBytes(bytes) {
    if (!Number.isSafeInteger(bytes) || bytes < 0) return notAvailable;
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
    let index = 0;
    while (bytes >= 1024 && index < units.length - 1) {
      bytes /= 1024;
      index++;
    }
    return `${bytes.toFixed(index ? 1 : 0)} ${units[index]}`;
  }

  function renderCapacity(name, total, used, available) {
    const percent = total > 0 && used >= 0 && used <= total ? 100 * used / total : null;
    setValue(name + '-val', percent === null ? notAvailable : percent.toFixed(1) + '%');
    setValue(name + '-used', formatBytes(used));
    setValue(name + '-available', formatBytes(available));
    setValue(name + '-total', formatBytes(total));
    if (name === 'ram') {
      if (percent === null) ramHistory.length = 0;
      else ramHistory.push(percent);
      if (ramHistory.length > 24) ramHistory.shift();
      drawRam();
      return;
    }
    const bar = document.getElementById(name + '-usage');
    bar.hidden = percent === null;
    bar.value = percent ?? 0;
    bar.toggleAttribute('data-high', percent >= 90);
  }

  function renderCpu(metrics) {
    const history = document.getElementById('cpu-history');
    const value = metrics.cpuPercent;
    setValue('cpu-summary', metrics.cpuModel);
    setValue('cpu-cores', metrics.cpuCores ? String(metrics.cpuCores) : notAvailable);
    document.getElementById('load-row').hidden = !metrics.loadAverage;
    setValue('overview-load', metrics.loadAverage?.map(n => n.toFixed(2)).join(' / '));
    if (!Number.isFinite(value)) {
      history.replaceChildren();
      setValue('cpu-val', notAvailable);
      return;
    }
    const percent = value.toFixed(1) + '%';
    setValue('cpu-val', percent);
    const bar = document.createElement('span');
    bar.style.height = percent;
    bar.title = percent;
    history.append(bar);
    if (history.childElementCount > 24) history.firstElementChild.remove();
  }

  function renderInfo(current = {}) {
    const metrics = current.overview || {};
    setValue('overview-uptime', formatUptime(current.uptimeSeconds ?? current.uptime));
    setValue('overview-system-uptime', formatUptime(metrics.systemUptime));
    setValue('overview-hostname', metrics.hostname);
    setValue('overview-os', metrics.osVersion);
    setValue('overview-kernel', metrics.kernel);
    setValue('overview-upload-limit', formatBytes(current.maxUploadSize));
    setValue('overview-version', current.version);
    setValue('overview-node-version', current.nodeVersion);
    setValue('overview-platform', current.platform);
    setValue('overview-architecture', current.architecture);
    setValue('overview-root-dir', current.locations?.map(item => item.name).join(' · ') || current.rootDir);
    setValue('overview-root-label', t(current.locations ? 'Locations' : 'Root directory'));
    setValue('overview-disk-title', t('Disk · {name}', { name: current.locations?.[0].name || 'ROOT_DIR' }));
    renderCpu(metrics);
    renderCapacity('ram', metrics.ramTotal, metrics.ramTotal - metrics.ramAvailable, metrics.ramAvailable);
    setValue('ram-free', formatBytes(metrics.ramFree));
    document.getElementById('ram-free-row').hidden = metrics.ramFree === metrics.ramAvailable;
    renderCapacity('disk', metrics.diskTotal, metrics.diskUsed, metrics.diskAvailable);
    setValue('network-title', t(metrics.networkScope === 'api' ? 'ServerFileHub traffic' : 'Network activity'));
    for (const [id, rate] of [['network-in', metrics.inbound], ['network-out', metrics.outbound]]) {
      setValue(id, Number.isFinite(rate) ? formatBytes(rate) + '/s' : notAvailable);
    }
  }

  function markUpdated() {
    const time = new Intl.DateTimeFormat(document.documentElement.lang, { timeStyle: 'medium' }).format(new Date());
    refreshStatus.textContent = t('Updated {time} • Auto-refresh: 15 seconds', { time });
  }

  async function refreshInfo() {
    if (refreshPending || window.serverFileHubUI.getState().connectionStatus !== 'connected') return;
    refreshPending = true;
    refreshButton.disabled = true;
    refreshStatus.textContent = t('Refreshing server information…');
    try {
      await window.serverFileHub.refreshServerInfo();
    } catch (error) {
      if (window.serverFileHubUI.getState().connectionStatus !== 'connected') return;
      refreshStatus.textContent = t('Refresh failed • showing last received data');
      window.serverFileHubUI.notify(
        error.message || 'Could not refresh server information.',
        'error'
      );
    } finally {
      refreshPending = false;
      refreshButton.disabled = false;
    }
  }

  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)
        || !event.target.closest('[data-action="refresh-server-info"]')) return;
    void refreshInfo();
  });

  window.serverFileHubUI.initPage('overview').then(({ active }) => {
    if (!active) return;
    new ResizeObserver(drawRam).observe(document.getElementById('ram-history'));
    window.serverFileHubUI.subscribeState((state) => {
      if (state.connectionStatus !== 'connected') {
        renderInfo();
        refreshStatus.textContent = t('Server is disconnected.');
        return;
      }
      renderInfo(state.serverInfo || {});
      if (state.serverInfo?.overview) markUpdated();
      else refreshStatus.textContent = t('Server metrics unavailable');
    });
    void refreshInfo();
  }).catch(() => {
    window.serverFileHubUI.notify('Could not verify the active connection.', 'error');
  });
})();
