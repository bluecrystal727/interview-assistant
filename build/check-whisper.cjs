const { statSync } = require('node:fs');
const path = require('node:path');
const { build } = require('../package.json');

const resources = build.extraResources.find(resource => resource.from === 'whisper');
const required = resources.filter.map(file => file === 'ggml-cpu-*.dll' ? 'ggml-cpu-x64.dll' : file);
const missing = required.filter(file => !statSync(path.join(__dirname, '..', resources.from, file), {
  throwIfNoEntry: false,
})?.size);

if (missing.length) {
  process.stderr.write('Cannot build without the bundled Whisper files in whisper/: ' + missing.join(', ') + '\n');
  process.exitCode = 1;
}
