const { createHash } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const asar = require('@electron/asar');

// Detect changed compiler output or a truncated archive before building an installer.
module.exports = async ({ appOutDir, electronPlatformName, packager }) => {
  const resources =
    electronPlatformName === 'darwin'
      ? path.join(appOutDir, packager.appInfo.productFilename + '.app', 'Contents', 'Resources')
      : path.join(appOutDir, 'resources');
  const archive = path.join(resources, 'app.asar');
  const files = asar.listPackage(archive).map((f) => f.slice(1));
  const owned = files.filter((f) => /^(dist|assets|src)[\\/]/.test(f) || f === 'package.json');
  for (const file of owned) {
    const info = asar.statFile(archive, file);
    if (!info.integrity) continue;
    const bytes = asar.extractFile(archive, file);
    if (createHash('sha256').update(bytes).digest('hex') !== info.integrity.hash)
      throw Error('Packaged content failed checksum verification: ' + file);
  }
  const metadata = JSON.parse(asar.extractFile(archive, 'package.json').toString());
  if (!files.includes(path.normalize(metadata.main))) throw Error('Packaged entry point is missing.');
  if (!fs.existsSync(resources)) throw Error('Application resources directory missing.');
};
