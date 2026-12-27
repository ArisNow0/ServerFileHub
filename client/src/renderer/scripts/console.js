(() => {
  const api = window.terminalApi;
  const { t, initialize } = window.serverFileHubI18n;
  const form = document.getElementById('login');
  const status = document.getElementById('status');
  const container = document.getElementById('terminal');
  const end = document.getElementById('end');
  const forget = document.getElementById('forget');
  const reconnect = document.getElementById('reconnect');
  const sessions = document.getElementById('sessions');
  const list = document.getElementById('session-list');
  const create = document.getElementById('create');
  const disconnect = document.getElementById('disconnect');
  const manager = document.getElementById('autostart');
  const autostartToggle = document.getElementById('autostart-toggle');
  const consoleToggle = document.getElementById('console-toggle');
  let showAutostart = false;
  let scriptAccess = false;
  let activeId = '';
  let pending = false;
  let terminal;
  let fit;
  let ready = false;
  let restoring = false;
  let linux = false;

  const panel = window.createAutostartPanel(id => {
    switchView(false);
    if (id !== activeId) selectSession(id);
  }, message => { status.textContent = t(message); });

  function switchView(show) {
    showAutostart = show;
    manager.hidden = !show;
    sessions.hidden = container.hidden = show;
    autostartToggle.hidden = show || !scriptAccess;
    consoleToggle.hidden = !show;
    if (show) {
      status.textContent = t('Autostart');
      status.dataset.state = '';
    } else {
      status.textContent = t(ready ? 'Connected' : 'Select session');
      status.dataset.state = ready ? 'ready' : '';
      resize();
      if (ready) terminal.focus();
    }
  }

  function size() {
    return { cols: Math.min(terminal.cols, 500), rows: Math.min(terminal.rows, 200) };
  }

  function resize() {
    if (!terminal || container.hidden || restoring) return;
    fit.fit();
    if (ready) api.resize(size());
  }

  api.onInfo(info => {
    initialize(info.language, info.messages);
    linux = info.platform === 'linux';
    showAutostart = info.autostart;
    document.getElementById('commands-title').textContent = t('Commands') + ' · ' + (linux ? 'Bash' : 'PowerShell');
    document.getElementById('host').textContent = info.host;
    document.getElementById('shell-name').textContent = linux ? t('Linux console') : 'Windows PowerShell';
    document.getElementById('linux-fields').hidden = !linux;
    form.elements.username.disabled = !linux;
    form.elements.userPassword.disabled = !linux;
    if (info.remembered) connect();
    else showLogin();
  });

  function showLogin() {
    form.hidden = false;
    form.elements[linux ? 'username' : 'password'].focus();
  }

  function connect(data = {}) {
    form.elements.password.value = '';
    form.elements.userPassword.value = '';
    form.hidden = true;
    reconnect.hidden = true;
    openTerminal();
    api.login({ ...data, ...size() });
  }

  function openTerminal(dimensions) {
    terminal?.dispose();
    container.hidden = !manager.hidden;
    terminal = new Terminal({
      theme: { background: '#11131a', foreground: '#e1e2ec', cursor: '#afc6ff' },
      fontFamily: 'Consolas, monospace', fontSize: 15, cursorBlink: true, scrollback: 5000
    });
    fit = new FitAddon.FitAddon();
    terminal.loadAddon(fit);
    terminal.open(container);
    terminal.onData(value => { if (ready && !pending && !restoring) api.write(value); });
    terminal.attachCustomKeyEventHandler(event => {
      if (!event.ctrlKey || event.altKey || event.metaKey) return true;
      const key = event.key.toLowerCase();
      const copy = (key === 'c' || event.code === 'KeyC') && (terminal.hasSelection() || event.shiftKey);
      const paste = key === 'v' || event.code === 'KeyV';
      if (!copy && !paste) return true;
      event.preventDefault();
      if (event.type === 'keydown' && !event.repeat && ready && !pending && !restoring) {
        if (copy) api.copy(terminal.getSelection());
        else api.paste();
      }
      return false;
    });
    if (dimensions) terminal.resize(dimensions.cols, dimensions.rows);
    else resize();
  }

  function setPending(value) {
    pending = value;
    list.disabled = create.disabled = end.disabled = value;
  }

  function selectSession(id) {
    if (pending) return;
    setPending(true);
    status.textContent = t('Connecting…');
    api.session({ type: id ? 'attach' : 'create', id, ...size() });
  }

  function showSession(id, message, dimensions) {
    setPending(false);
    activeId = id;
    list.value = id;
    ready = Boolean(id);
    end.hidden = !ready;
    status.dataset.state = ready ? 'ready' : '';
    status.textContent = t(message);
    if (ready) {
      restoring = Boolean(dimensions);
      openTerminal(dimensions);
      if (manager.hidden) terminal.focus();
    } else {
      restoring = false;
      terminal.clear();
      terminal.reset();
      if (manager.hidden) list.focus();
    }
  }

  api.onSession(message => {
    if (message?.type?.startsWith('autostart')) {
      panel.receive(message);
    } else if (message.type === 'sessions') {
      list.replaceChildren(new Option(t('Select session'), ''));
      list.options[0].disabled = true;
      for (const session of message.sessions) {
        const label = session.attached ? 'Session {number} · Connected' : 'Session {number} · Detached';
        list.add(new Option(session.name ? session.name + ' — ' + t(label, session) : t(label, session), session.id));
      }
      list.value = activeId;
      if (!list.value) list.selectedIndex = 0;
    } else if (message.type === 'attached') {
      showSession(message.id, 'Connected', message.cols && message.rows ? message : null);
    } else if (message.type === 'resized') {
      const target = terminal;
      target.write('', () => {
        if (terminal === target) target.resize(message.cols, message.rows);
      });
    } else if (message.type === 'ended') {
      showSession('', 'Session ended.');
    } else if (message.type === 'limit' || message.type === 'missing' || message.type === 'directory-error') {
      setPending(false);
      list.value = activeId;
      if (!list.value) list.selectedIndex = 0;
      const errors = {
        limit: 'Four sessions are already open.',
        missing: 'Session unavailable.',
        'directory-error': 'The console directory is unavailable.'
      };
      status.textContent = t(errors[message.type]);
      if (ready) terminal.focus();
      else activeId = '';
    }
  });

  form.addEventListener('submit', event => {
    event.preventDefault();
    connect(Object.fromEntries(new FormData(form)));
  });

  api.onPaste(text => {
    if (ready && !pending && !restoring && text) terminal.paste(text);
  });
  api.onOutput(data => {
    if (!restoring) return terminal?.write(data);
    const target = terminal;
    target.write(data, () => {
      if (terminal === target) restoring = false;
    });
  });
  api.onStatus(({ state, text, remembered, autostart }) => {
    status.textContent = t(text);
    status.dataset.state = state;
    if (state === 'limit') return;
    ready = state === 'ready';
    const connected = ready || state === 'authenticated';
    disconnect.hidden = !connected;
    forget.hidden = !connected && !remembered;
    if (state === 'authenticated') {
      scriptAccess = autostart;
      if (showAutostart && !scriptAccess) {
        status.textContent = t('Autostart is unavailable for this account.');
        container.hidden = true;
        consoleToggle.hidden = false;
        return;
      }
      switchView(showAutostart);
      if (!showAutostart) selectSession(activeId);
    } else if (ready) {
      resize();
      terminal.focus();
    } else if (state === 'closed') {
      restoring = false;
      setPending(false);
      manager.hidden = autostartToggle.hidden = consoleToggle.hidden = true;
      panel.reset();
      sessions.hidden = end.hidden = true;
      terminal?.dispose();
      terminal = null;
      container.hidden = true;
      reconnect.hidden = !remembered;
      if (remembered) reconnect.focus();
      else showLogin();
    }
  });
  new ResizeObserver(resize).observe(container);
  autostartToggle.addEventListener('click', () => switchView(true));
  consoleToggle.addEventListener('click', () => switchView(false));
  document.getElementById('new-window').addEventListener('click', api.newWindow);
  reconnect.addEventListener('click', () => connect());
  forget.addEventListener('click', api.forget);
  list.addEventListener('change', () => selectSession(list.value));
  create.addEventListener('click', () => selectSession(''));
  disconnect.addEventListener('click', api.disconnect);
  end.addEventListener('click', () => {
    if (window.confirm(t('End this session for all connected windows?'))) {
      setPending(true);
      api.end();
    }
  });
})();
