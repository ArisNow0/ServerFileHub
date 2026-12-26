(() => {
  const { t } = window.serverFileHubI18n;
  let transfers = [];
  let currentFilter = 'all';
  const directionFilter = document.getElementById('transfer-direction');
  const running = transfer => ['queued', 'preparing', 'active'].includes(transfer.status);
  let cancelling = new Set();

  function formatBytes(bytes) {
    if (!Number.isSafeInteger(bytes) || bytes < 0) return '—';
    if (bytes < 1024) return `${bytes} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let unit = '';
    for (const nextUnit of units) {
      value /= 1024;
      unit = nextUnit;
      if (value < 1024 || nextUnit === units[units.length - 1]) break;
    }
    return `${value.toFixed(value >= 10 ? 0 : 1)} ${unit}`;
  }

  function formatTime(value) {
    if (typeof value !== 'string') return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? '—'
      : new Intl.DateTimeFormat(document.documentElement.lang, { dateStyle: 'short', timeStyle: 'medium' }).format(date);
  }

  function statusLabel(status) {
    return t(({
      queued: 'Queued',
      preparing: 'Preparing',
      interrupted: 'Interrupted',
      active: 'Active',
      completed: 'Completed',
      failed: 'Failed',
      cancelled: 'Cancelled'
    })[status] || 'Unknown');
  }

  function visibleTransfers() {
    return transfers.filter(transfer => (directionFilter.value === 'all' || directionFilter.value === transfer.direction)
      && (currentFilter === 'all' || (currentFilter === 'active' ? running(transfer) : transfer.status === currentFilter)));
  }

  function element(tagName, className, text) {
    const node = document.createElement(tagName);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function createTransferCard(transfer) {
    const card = element(
      'article',
      'p-gutter-lg rounded-lg bg-dark-surface-container-low border border-dark-outline-variant flex items-center justify-between gap-gutter-xl'
    );
    const direction = t(transfer.direction === 'upload' ? 'Upload' : 'Download');
    const active = transfer.status === 'active';
    const complete = transfer.status === 'completed';
    const failed = transfer.status === 'failed';
    const color = failed ? 'text-danger' : complete ? 'text-success' : 'text-accent';
    const icon = element(
      'span',
      `material-symbols-outlined text-[18px] ${color}`,
      transfer.direction === 'upload' ? 'arrow_upward' : 'arrow_downward'
    );
    icon.setAttribute('aria-hidden', 'true');
    const iconBox = element(
      'div',
      `w-9 h-9 rounded-md bg-dark-surface-container border border-dark-outline-variant flex items-center justify-center shrink-0 ${color}`
    );
    iconBox.append(icon);

    const details = element('div', 'flex flex-col gap-gutter-xs min-w-0 flex-1');
    const heading = element('div', 'flex items-center justify-between gap-gutter-md');
    const filename = element('span', 'font-title text-title-md text-dark-on-surface truncate', transfer.name);
    filename.title = transfer.name;
    heading.append(
      filename,
      element('span', 'text-sm tabular-nums shrink-0', transfer.percent === null ? '—' : `${transfer.percent}%`),
      element('span', 'font-mono text-mono-sm text-dark-on-surface-variant tabular-nums shrink-0',
        transfer.totalBytes === null
          ? t('{size} transferred', { size: formatBytes(transfer.transferredBytes) })
          : `${formatBytes(transfer.transferredBytes)} / ${formatBytes(transfer.totalBytes)}`)
    );

    const progressTrack = element('div', 'w-full h-1.5 rounded-full bg-dark-surface-container overflow-hidden');
    const progress = element('div', `h-full ${failed ? 'bg-danger' : complete ? 'bg-success' : 'bg-accent'}`);
    if (transfer.totalBytes !== null && transfer.totalBytes > 0) {
      const percentage = Math.max(0, Math.min(100, transfer.transferredBytes / transfer.totalBytes * 100));
      progress.style.width = `${percentage}%`;
      progress.setAttribute('role', 'progressbar');
      progress.setAttribute('aria-valuenow', String(Math.round(percentage)));
      progress.setAttribute('aria-valuemin', '0');
      progress.setAttribute('aria-valuemax', '100');
    } else if (complete) {
      progress.style.width = '100%';
    } else if (active && transfer.totalBytes === null) {
      progress.classList.add('w-1/3', 'animate-pulse');
      progress.setAttribute('aria-label', t('Transfer progress is not available'));
    } else {
      progress.style.width = '0%';
    }
    progressTrack.append(progress);

    const metadata = element('div', 'flex items-center justify-between gap-gutter-md');
    const pathLabel = `${direction} • ${transfer.source} → ${transfer.destination || '—'}`;
    metadata.append(
      element('span', 'font-mono text-mono-sm text-dark-on-surface-variant truncate', pathLabel),
      element('span', `font-body text-body-sm ${failed ? 'text-danger' : 'text-dark-on-surface-variant'} shrink-0`,
        transfer.retryAt ? t('Retry at {time}', { time: formatTime(transfer.retryAt) }) : statusLabel(transfer.status))
    );

    const timing = element('div', 'flex items-center justify-between gap-gutter-md');
    timing.append(
      element('span', 'font-body text-body-sm text-dark-on-surface-variant',
        transfer.startedAt ? t('Started: {time}', { time: formatTime(transfer.startedAt) })
          : t('Queued: {time}', { time: formatTime(transfer.createdAt) })),
      element('span', 'font-body text-body-sm text-dark-on-surface-variant',
        transfer.finishedAt ? t('Finished: {time}', { time: formatTime(transfer.finishedAt) }) : '')
    );

    details.append(heading, progressTrack, metadata, timing);
    if (active && Number.isSafeInteger(transfer.speedBytesPerSecond)) {
      details.append(element(
        'span',
        'font-mono text-mono-sm text-dark-on-surface-variant tabular-nums',
        `${formatBytes(transfer.speedBytesPerSecond)}/s${transfer.remainingSeconds === null ? '' : ' • ' + t('{count} s left', { count: transfer.remainingSeconds })}`
      ));
    }
    if (transfer.attempts > 1 || transfer.retryAt) {
      const attempt = element('span', 'text-sm text-dark-on-surface-variant', t('Attempt {count}', { count: transfer.attempts }));
      if (transfer.retryAt) {
        const timer = element('span', '', '');
        timer.dataset.retryAt = transfer.retryAt;
        attempt.append(timer);
      }
      details.append(attempt);
    }
    if (transfer.error) {
      details.append(element('span', 'font-body text-body-sm text-danger', t(transfer.error)));
    }

    const content = element('div', 'flex items-center gap-gutter-md min-w-0 flex-1');
    content.append(iconBox, details);
    card.append(content);

    if (running(transfer) || transfer.status === 'interrupted') {
      if (transfer.canResume) {
        const resume = element('button', 'px-3 py-1 rounded-md bg-accent text-on-accent', t('Resume'));
        resume.type = 'button';
        resume.dataset.transferAction = 'resume';
        resume.dataset.id = transfer.id;
        card.append(resume);
      }
      const cancel = element(
        'button',
        'w-8 h-8 rounded-md bg-dark-surface-container border border-dark-outline-variant text-dark-on-surface-variant hover:text-danger hover:border-danger flex items-center justify-center disabled:opacity-50'
      );
      const closeIcon = element('span', 'material-symbols-outlined text-[16px]', 'close');
      closeIcon.setAttribute('aria-hidden', 'true');
      cancel.append(closeIcon);
      cancel.type = 'button';
      cancel.dataset.transferAction = 'cancel';
      cancel.dataset.id = transfer.id;
      cancel.disabled = cancelling.has(transfer.id);
      cancel.setAttribute('aria-label', t('Cancel {direction} of {name}', { direction: direction.toLowerCase(), name: transfer.name }));
      card.append(cancel);
    } else {
      for (const action of transfer.canRetry ? ['retry', 'remove'] : ['remove']) {
        const button = element('button', 'px-3 py-1 rounded-md border border-dark-outline-variant hover:bg-dark-surface-container-high',
          t(action === 'retry' ? 'Retry' : 'Remove'));
        button.type = 'button';
        button.dataset.transferAction = action;
        button.dataset.id = transfer.id;
        card.append(button);
      }
    }
    return card;
  }

  function updateFilters() {
    const counts = {
      all: transfers.length,
      active: transfers.filter(running).length,
      completed: transfers.filter((transfer) => transfer.status === 'completed').length,
      failed: transfers.filter((transfer) => transfer.status === 'failed').length,
      cancelled: transfers.filter((transfer) => transfer.status === 'cancelled').length
    };
    for (const tab of document.querySelectorAll('.filter-tab')) {
      const filter = tab.dataset.filter;
      const label = filter[0].toUpperCase() + filter.slice(1);
      tab.textContent = `${t(label)} (${counts[filter] ?? 0})`;
    }
  }

  function updateSummary() {
    const active = transfers.filter((transfer) => transfer.status === 'active');
    const knownSpeeds = active
      .map((transfer) => transfer.speedBytesPerSecond)
      .filter(Number.isSafeInteger);
    const summary = document.getElementById('transfer-summary');
    const progress = document.getElementById('overall-progress');
    const jobs = transfers.filter(running);
    const total = jobs.reduce((sum, job) => sum + job.totalBytes, 0);
    const bytes = jobs.reduce((sum, job) => sum + job.transferredBytes, 0);
    progress.hidden = !jobs.length;
    if (total && jobs.every(job => job.totalBytes !== null)) progress.value = 100 * bytes / total;
    else progress.removeAttribute('value');
    if (!active.length) {
      summary.textContent = jobs.length ? t('{count} waiting or preparing', { count: jobs.length }) : t('No active transfers');
    } else if (knownSpeeds.length) {
      summary.textContent = t('{count} active', { count: active.length }) + ' • '
        + formatBytes(knownSpeeds.reduce((sum, speed) => sum + speed, 0)) + '/s';
    } else {
      summary.textContent = t('{count} active', { count: active.length });
    }
    if (active.length && jobs.length > active.length) {
      summary.textContent += ' • ' + t('{count} waiting or preparing', { count: jobs.length - active.length });
    }
    if (progress.hasAttribute('value')) summary.textContent += ` • ${Math.floor(progress.value)}%`;
  }

  function updateCountdowns() {
    for (const timer of document.querySelectorAll('[data-retry-at]')) {
      const seconds = Math.max(0, Math.ceil((Date.parse(timer.dataset.retryAt) - Date.now()) / 1000));
      timer.textContent = ' • ' + t('Retry in {count} s', { count: seconds });
    }
  }

  function renderTransfers() {
    const container = document.getElementById('transfers-list');
    const visible = visibleTransfers();
    container.replaceChildren();
    if (!visible.length) {
      const empty = element(
        'div',
        'p-section rounded-lg border border-dark-outline-variant bg-dark-surface-container-low text-center'
      );
      empty.append(element(
        'p',
        'font-body text-body-md text-dark-on-surface-variant',
        t(transfers.length ? 'No transfers match this filter.' : 'No transfers yet.')
      ));
      container.append(empty);
    } else {
      const fragment = document.createDocumentFragment();
      for (const transfer of visible) fragment.append(createTransferCard(transfer));
      container.append(fragment);
    }
    updateCountdowns();
    updateFilters();
    updateSummary();
  }

  function updateTransfers(nextTransfers) {
    if (!Array.isArray(nextTransfers)) return;
    transfers = nextTransfers.filter((transfer) => transfer
      && typeof transfer.id === 'string'
      && ['upload', 'download'].includes(transfer.direction)
      && ['queued', 'preparing', 'active', 'completed', 'failed', 'cancelled', 'interrupted'].includes(transfer.status));
    cancelling = new Set([...cancelling].filter((id) => transfers.some(
      (transfer) => transfer.id === id && running(transfer)
    )));
    renderTransfers();
  }

  directionFilter.addEventListener('change', renderTransfers);
  document.addEventListener('click', async (event) => {
    if (!(event.target instanceof Element)) return;
    const tab = event.target.closest('[data-filter]');
    if (tab) {
      currentFilter = tab.dataset.filter;
      document.querySelectorAll('.filter-tab').forEach((button) => {
        const selected = button === tab;
        button.classList.toggle('bg-dark-surface-container-high', selected);
        button.classList.toggle('text-dark-on-surface', selected);
        button.classList.toggle('text-dark-on-surface-variant', !selected);
      });
      renderTransfers();
      return;
    }

    if (event.target.closest('[data-action="clear-completed"]')) {
      try {
        updateTransfers(await window.serverFileHub.clearCompletedTransfers());
      } catch (error) {
        window.serverFileHubUI.notify(error.message || 'Could not clear completed transfers.', 'error');
      }
      return;
    }

    if (event.target.closest('[data-action="clear-history"]')) {
      try {
        updateTransfers(await window.serverFileHub.clearTransferHistory());
      } catch {
        window.serverFileHubUI.notify('Could not clear history.', 'error');
      }
      return;
    }
    const action = event.target.closest('[data-transfer-action]');
    if (!action || cancelling.has(action.dataset.id)) return;
    const id = action.dataset.id;
    cancelling.add(id);
    renderTransfers();
    try {
      if (action.dataset.transferAction === 'resume') await window.serverFileHub.resumeTransfer(id);
      else if (action.dataset.transferAction === 'retry') await window.serverFileHub.retryTransfer(id);
      else if (action.dataset.transferAction === 'remove') await window.serverFileHub.clearTransferHistory(id);
      else await window.serverFileHub.cancelTransfer(id);
    } catch (error) {
      window.serverFileHubUI.notify(error.message || 'Could not update the transfer.', 'error');
    } finally {
      cancelling.delete(id);
      try {
        updateTransfers(await window.serverFileHub.getTransfers());
      } catch {
        renderTransfers();
      }
    }
  });

  window.serverFileHubUI.initPage('transfers').then(async ({ active }) => {
    if (!active) return;
    const timer = setInterval(updateCountdowns, 1000);
    window.addEventListener('pagehide', () => clearInterval(timer), { once: true });
    window.serverFileHub.onTransfersChanged(updateTransfers);
    try {
      updateTransfers(await window.serverFileHub.getTransfers());
    } catch (error) {
      window.serverFileHubUI.notify(error.message || 'Could not read transfer status.', 'error');
    }
  }).catch(() => window.serverFileHubUI.notify('Could not verify the active connection.', 'error'));
})();
