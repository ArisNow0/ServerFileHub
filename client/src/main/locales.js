const fs = require('node:fs');
const path = require('node:path');
const { translate } = require('../renderer/scripts/i18n');

const directory = path.join(__dirname, '../locales');
const catalogs = new Map();
const languages = [];
for (const file of fs.readdirSync(directory, { withFileTypes: true })) {
  if (!file.isFile() || !file.name.endsWith('.json')) continue;
  const code = file.name.slice(0, -5);
  try {
    const locale = new Intl.Locale(code);
    const messages = JSON.parse(fs.readFileSync(path.join(directory, file.name), 'utf8').replace(/^\uFEFF/, ''));
    if (!messages || Array.isArray(messages) || typeof messages !== 'object'
        || Object.values(messages).some(value => typeof value !== 'string' || !value.trim())) {
      throw new TypeError('Invalid translation catalog');
    }
    const name = new Intl.DisplayNames(locale.baseName, { type: 'language' }).of(locale.baseName);
    languages.push({ code, name: name[0].toLocaleUpperCase(locale.baseName) + name.slice(1) });
    catalogs.set(code, messages);
  } catch (error) {
    console.warn(`Skipping locale ${file.name}: ${error.message}`);
  }
}
languages.sort((a, b) => a.code.localeCompare(b.code, 'en'));

function hasLanguage(code) {
  return catalogs.has(code);
}

function catalogFor(language) {
  return catalogs.get(language) || catalogs.get('en') || {};
}

function translateFor(language, key, values) {
  return translate(catalogFor(language), key, values);
}

module.exports = { catalogFor, translateFor, languages, hasLanguage };
