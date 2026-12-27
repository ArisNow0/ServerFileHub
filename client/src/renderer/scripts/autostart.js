window.createAutostartPanel = function (openSession, notify) {
  const { t } = window.serverFileHubI18n;
  const api = window.terminalApi;
  const form = document.getElementById('script-editor');
  const list = document.getElementById('scripts');
  const add = document.getElementById('new-script');
  const run = document.getElementById('run-script');
  const stop = document.getElementById('stop-script');
  const open = document.getElementById('open-script');
  const remove = document.getElementById('delete-script');
  const save = document.getElementById('save-script');
  const fields = form.elements;
  let scripts = [];
  let selected;
  let dirty = false;
  let pending = false;

  function render() {
    list.replaceChildren();
    for (const script of scripts) {
      const row = document.createElement('button');
      row.type = 'button';
      row.textContent = script.name;
      row.setAttribute('aria-pressed', String(script.id === selected?.id));
      const state = document.createElement('small');
      state.textContent = t(script.sessionId ? 'Running' : 'Stopped');
      if (script.enabled) state.textContent += ' · ' + t('Autostart');
      state.classList.toggle('running', Boolean(script.sessionId));
      row.append(state);
      row.disabled = pending;
      row.addEventListener('click', () => select(script));
      list.append(row);
    }
    const running = Boolean(selected?.sessionId);
    run.hidden = running;
    open.hidden = stop.hidden = !running;
    remove.hidden = !selected || running;
    run.disabled = pending || dirty || !selected;
    save.disabled = pending || !dirty;
    add.disabled = open.disabled = stop.disabled = remove.disabled = pending;
    fields.name.disabled = fields.commands.disabled = fields.enabled.disabled = pending;
  }

  function select(script, force = false) {
    if (!force && dirty && !window.confirm(t('Discard unsaved script changes?'))) return;
    selected = script;
    fields.name.value = script?.name || '';
    fields.commands.value = script?.commands || '';
    fields.enabled.checked = script?.enabled ?? true;
    dirty = false;
    render();
    if (!script) fields.name.focus();
  }

  function request(action, values = {}) {
    if (pending) return;
    pending = true;
    render();
    api.autostart({ action, id: selected?.id, revision: selected?.revision, ...values });
  }

  add.addEventListener('click', () => select());
  form.addEventListener('input', () => {
    dirty = true;
    render();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!fields.name.value.trim() || !fields.commands.value.trim()) {
      notify('Enter a name and commands.');
      return;
    }
    request('save', { name: fields.name.value, commands: fields.commands.value, enabled: fields.enabled.checked });
  });
  run.addEventListener('click', () => request('run'));
  open.addEventListener('click', () => openSession(selected.sessionId));
  stop.addEventListener('click', () => {
    if (window.confirm(t('End this session for all connected windows?'))) {
      request('stop', { sessionId: selected.sessionId });
    }
  });
  remove.addEventListener('click', () => {
    if (window.confirm(t('Delete script {name}?', { name: selected.name }))) request('delete');
  });

  function receive(message) {
    if (message.type === 'autostarts') {
      scripts = message.scripts;
      const current = scripts.find(item => item.id === selected?.id);
      if (dirty) {
        if (selected) selected = { ...selected, sessionId: current?.sessionId };
        render();
      } else {
        pending = false;
        select(current || scripts[0], true);
      }
    } else if (message.type === 'autostart-saved') {
      pending = false;
      select(scripts.find(item => item.id === message.id) || scripts[0], true);
      notify(message.action === 'delete' ? 'Script deleted.' : 'Script saved.');
    } else if (message.type === 'autostart-error') {
      pending = false;
      render();
      notify('Could not update the script. Check its settings and try again.');
    }
  }

  return {
    receive,
    reset() {
      scripts = [];
      pending = false;
      select(undefined, true);
    }
  };
};
