const fs = require('fs');
const path = require('path');

const FALLBACK_VERSION = '1.14.0';

function resolveVersion() {
  const candidates = [
    path.join(__dirname, '..', 'package.json'),
    path.join(__dirname, '..', 'plugin.json'),
  ];
  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue;
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed.version === 'string' && parsed.version.trim()) {
        return parsed.version.trim();
      }
    } catch (e) {}
  }
  return FALLBACK_VERSION;
}

const PLUGIN_VERSION = resolveVersion();

module.exports = {
  PLUGIN_VERSION,
  resolveVersion,
};
