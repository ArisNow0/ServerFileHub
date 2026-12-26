(() => {
  const api = window.terminalApi;
  const { t, initialize } = window.serverFileHubI18n;
  const form = document.getElementById('login');
  const status = document.getElementById('status');
  const container = document.getElementById('terminal');
  const end = document.getElementById('end');
  const forget = document.getElementById('forget');
  const reconnect = document.getElementById('reconnect');
  let terminal;
  let fit;
  let ready = false;
  let linux = false;

  function size() {
    return { cols: Math.min(terminal.cols, 500), rows: Math.min(terminal.rows, 200) };
  }

  function resize() {
    if (!terminal || container.hidden) return;
    fit.fit();
    if (ready) api.resize(size());
  }

  api.onInfo(info => {
    initialize(info.language, info.messages);
    linux = info.platform === 'linux';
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
    container.hidden = false;
    terminal = new Terminal({
      theme: { background: '#11131a', foreground: '#e1e2ec', cursor: '#afc6ff' },
      fontFamily: 'Consolas, monospace', fontSize: 15, cursorBlink: true, scrollback: 5000
    });
    fit = new FitAddon.FitAddon();
    terminal.loadAddon(fit);
    terminal.open(container);
    terminal.onData(value => { if (ready) api.write(value); });
    resize();
    api.login({ ...data, ...size() });
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    connect(Object.fromEntries(new FormData(form)));
  });

  api.onOutput(data => terminal?.write(data));
  api.onStatus(({ state, text, remembered }) => {
    status.textContent = t(text);
    status.dataset.state = state;
    if (state === 'limit') return;
    ready = state === 'ready';
    end.hidden = !ready;
    forget.hidden = !ready && !remembered;
    if (ready) {
      resize();
      terminal.focus();
    } else if (state === 'closed') {
      terminal?.dispose();
      terminal = null;
      container.hidden = true;
      reconnect.hidden = !remembered;
      if (remembered) reconnect.focus();
      else showLogin();
    }
  });
  new ResizeObserver(resize).observe(container);
  document.getElementById('new-window').addEventListener('click', api.newWindow);
  reconnect.addEventListener('click', () => connect());
  forget.addEventListener('click', api.forget);
  end.addEventListener('click', api.end);
})();
