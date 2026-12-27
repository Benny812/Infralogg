// SPDX-License-Identifier: MPL-2.0
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';

// npm provenance for the inspected artifacts. A changed artifact needs a new review.
const core = 'ad49ff8642c1193f70b7fe87448de6afe6ded2a3';
const support = '1359f227480e4b5aa9a83d597b0ceb211a9517c5';
const sources: Record<string, string> = {
  jYgtO8xxkpWRvd0H: core,
  'IoHib1tR6T8/LP05': core,
  jDqsKL8vVYgHxlnl: core,
  TciiPMQoP7FlhGGd: '77673481c8441219a386a1fdfea6e6c8ccc861e3',
  JTJlf5hnYK4xIQmt: support,
  kKeHlBozRvCBF0Ag: support,
  // All six Lifecycle sources match the package tag and reproduce the installed JS.
  '+ct/FwFMwdDqB/AU': core,
};

const packages = [
  ['@ifc-lite/parser', 'IFClite Parser'],
  ['@ifc-lite/geometry', 'IFClite Geometry'],
  ['@ifc-lite/wasm', 'IFClite WASM'],
  ['@ifc-lite/data', 'IFClite Data'],
  ['three', 'Three.js'],
  ['dxf-parser', 'DXF Parser'],
  ['@ifc-lite/encoding', 'IFClite Encoding'],
  ['@ifc-lite/load-trace', 'IFClite Load Trace'],
  ['@ifc-lite/wasm-lifecycle', 'IFClite WASM Lifecycle'],
  ['loglevel', 'loglevel', 'LICENSE-MIT'],
  ['decimal.js', 'decimal.js', 'LICENCE.md'],
  ['fflate', 'fflate'],
  ['jszip', 'JSZip', 'LICENSE.markdown'],
  ['@tauri-apps/api', 'Tauri API', 'LICENSE-MIT'],
];

export function applicationInfo(): Plugin {
  const read = (file: string) => readFileSync(resolve(file), 'utf8');
  const { version, repository } = JSON.parse(read('package.json'));
  // Set repository to the canonical HTTPS URL after the public repository exists.
  const sourceUrl = repository ? `${repository}/tree/v${version}` : '';
  const lock = JSON.parse(read('package-lock.json')).packages;
  const notices = new Map<string, string[]>();
  const references = ['IFClite – motsvarande källkod under MPL-2.0'];
  const components = packages.map(([id, name, file = 'LICENSE']) => {
    const path = 'node_modules/' + id;
    const pkg = JSON.parse(read(path + '/package.json'));
    if (pkg.name !== id || pkg.version !== lock[path]?.version || !pkg.license) {
      throw new Error('Kontrollera installation och låsfil för ' + id);
    }
    const title = id + ' ' + pkg.version;
    if (id.startsWith('@ifc-lite/')) {
      const commit = sources[lock[path].integrity.slice(7, 23)];
      if (!commit) throw new Error('Kontrollera källrevision för ' + title);
      references.push(title + (id.endsWith('wasm-lifecycle') ? ' (verifierad källkod)' : ''),
        'https://github.com/LTplus-AG/ifc-lite/tree/' + commit);
    }
    const text = read(path + '/' + file);
    if (!notices.has(text)) notices.set(text, []);
    notices.get(text)!.push(title);
    return { name, version: pkg.version, license: pkg.license };
  });
  const lifecycle = 'bd31f088ebaab4f0e389c6d5b05ecef75f333621';
  const wasmNotices = read('node_modules/@ifc-lite/wasm/THIRD_PARTY_NOTICES.txt')
    .replace('tree/<tag>', 'tree/v16.0.0')
    .replace(/^Release owner: replace <tag>.*$/m, 'Release tag v16.0.0 verified at ' + core + '.');
  const zlibNotice = read('node_modules/jszip/node_modules/pako/lib/zlib/deflate.js')
    .match(/^\/\/ \(C\) 1995-2013 Jean-loup Gailly and Mark Adler[\s\S]*?^\/\/ 3\. This notice may not be removed or altered from any source distribution\./m);
  if (!zlibNotice || !wasmNotices.includes('tree/v16.0.0') || wasmNotices.includes('<tag>')) {
    throw new Error('Kontrollera Zlib-meddelandet och IFClites WASM-källhänvisning.');
  }
  const source = [
    `Infralogg ${version} – MPL-2.0`,
    sourceUrl || 'Den publika källkoden för denna version har ännu inte publicerats.',
    'Logotyp och favicon (infralogg-favicon.svg) – CC0 1.0, https://creativecommons.org/publicdomain/zero/1.0/',
    'CC0 för grafiken ger ingen rätt till namnet Infralogg som kännetecken.',
    'Infralogg bygger på IFClites Three.js-mall med ändringar.',
    'https://github.com/LTplus-AG/ifc-lite/blob/v16.0.0/packages/create-ifc-lite/src/templates/threejs.ts',
    ...references,
    'WASM Lifecycle 0.3.0 – de sex TypeScript-källfilerna överensstämmer med v16.0.0 och gav byteidentiska installerade JS-filer vid transpilering. npm-provenance saknas.',
    'https://github.com/LTplus-AG/ifc-lite/tree/' + lifecycle + '/packages/wasm-lifecycle',
    'JSZip och Tauri API används enligt MIT-alternativet. IFClite Geometry omfattar även geometriworkern.',
    ...Array.from(notices, ([text, names]) => names.join(', ') + '\n' + text),
    'Kompletterande meddelanden för JSZip och körningshjälpare',
    ...['jszip/node_modules/pako/LICENSE', 'lie/license.md', 'immediate/LICENSE.txt', 'setimmediate/LICENSE.txt']
      .map(path => path + '\n' + read('node_modules/' + path)),
    'pako (JSZip) – Zlib, lib/zlib/deflate.js',
    zlibNotice[0],
    read('node_modules/vite/LICENSE.md').split('# Licenses of bundled dependencies')[0],
    'WASM – leverantörens bredare inventering. Den omfattar även delar som inte nödvändigtvis ingår i bygget.',
    wasmNotices,
  ].join('\n\n');
  const fileName = 'licenser.txt';
  return {
    name: 'infralogg-application-info',
    config: () => ({ define: { __APP_INFO__: JSON.stringify({ version, components, sourceUrl }) } }),
    configureServer(server) {
      server.middlewares.use('/' + fileName, (_req, res) => {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end(source);
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName, source });
    },
  };
}
