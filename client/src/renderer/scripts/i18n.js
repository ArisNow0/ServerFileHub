function translate(messages, key, values = {}) {
  if (typeof key !== 'string') return '';
  const text = Object.hasOwn(messages, key) ? messages[key] : key;
  return text.replace(/\{(\w+)\}/g, (match, name) => Object.hasOwn(values, name) ? String(values[name]) : match);
}

if (typeof module !== 'undefined') module.exports = { translate };
if (typeof window !== 'undefined') {
  let messages = {};
  const t = (key, values) => translate(messages, key, values);
  function localize(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.parentElement?.closest('script, style, .material-symbols-outlined, textarea, code')) continue;
      const key = node.nodeValue.trim().replace(/\s+/g, ' ');
      if (Object.hasOwn(messages, key)) node.nodeValue = node.nodeValue.replace(node.nodeValue.trim(), t(key));
    }
    for (const element of root.querySelectorAll('[aria-label], [title], [placeholder]')) {
      for (const attribute of ['aria-label', 'title', 'placeholder']) {
        if (element.hasAttribute(attribute)) element.setAttribute(attribute, t(element.getAttribute(attribute)));
      }
    }
    for (const template of root.querySelectorAll('template')) localize(template.content);
  }
  function initialize(language, catalog) {
    messages = catalog || {};
    document.documentElement.lang = language || 'en';
    localize(document);
  }
  window.serverFileHubI18n = Object.freeze({ initialize, localize, t });
}
