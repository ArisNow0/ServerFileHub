const { version } = require('../../package.json');

const repository = 'https://github.com/ArisNow0/ServerFileHub';
const api = 'https://api.github.com/repos/ArisNow0/ServerFileHub/releases';
const clientTag = /^client-v(\d+\.\d+\.\d+)$/;
const clientArchive = process.platform === 'linux'
  ? /^ServerFileHub-client-(\d+\.\d+\.\d+)-linux-x64\.tar\.gz$/
  : /^ServerFileHub-client-(\d+\.\d+\.\d+)-win-x64\.zip$/;

function compareVersions(left, right) {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

async function checkForUpdates() {
  let latest = null;
  for (let page = 1; ; page++) {
    const response = await fetch(`${api}?per_page=100&page=${page}`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'ServerFileHub' },
      redirect: 'error',
      signal: AbortSignal.timeout(12000)
    });
    if (!response.ok) throw new Error('GitHub releases unavailable');
    const releases = await response.json();
    for (const release of releases) {
      if (release.draft || release.prerelease) continue;
      const tagged = clientTag.exec(release.tag_name)?.[1];
      const uploaded = release.assets?.map(asset => clientArchive.exec(asset.name)?.[1]).find(Boolean);
      const candidate = tagged || uploaded;
      if (candidate && (!latest || compareVersions(candidate, latest) > 0)) latest = candidate;
    }
    if (!response.headers.get('link')?.includes('rel="next"')) break;
  }
  return { latest, available: latest !== null && compareVersions(latest, version) > 0 };
}

module.exports = { repository, version, checkForUpdates };
