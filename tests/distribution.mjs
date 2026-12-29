// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const read = path => readFileSync(path, 'utf8');
const { version, repository } = JSON.parse(read('package.json'));
const notices = read('dist/licenser.txt');
assert.ok(notices.includes('Infralogg ' + version + ' – MPL-2.0'));
assert.ok(notices.includes(repository ? repository + '/tree/v' + version : 'ännu inte publicerats'));
for (const name of ['@ifc-lite/parser', '@ifc-lite/wasm', '@ifc-lite/wasm-lifecycle']) {
  const pkg = JSON.parse(read('node_modules/' + name + '/package.json'));
  assert.ok(notices.includes(name + ' ' + pkg.version), name);
}
assert.ok(!notices.includes('<tag>'));
assert.ok(notices.includes('pako (JSZip) – Zlib'));
assert.ok(notices.includes('tree/v16.0.0'));
assert.equal(notices.match(/^=== .* ===/gm)?.length, 230);
const files = readdirSync('dist', { recursive: true });
assert.ok(!files.some(file => /\.(ifc|ifczip|dxf|png)$/i.test(file)));
assert.equal(files.filter(file => file.endsWith('.wasm')).length, 3);
assert.equal(read('public/tin.svg'), read('dist/tin.svg'));
const demo = JSON.parse(read('examples/projekt/demo/projekt.json'));
assert.ok(demo.name.trim());
assert.equal(demo.model, 'demo-r02.ifc');
for (const name of ['demo-r01.ifc', demo.model]) {
  assert.match(read('examples/projekt/demo/' + name), /ISO-10303-21;/);
}
console.log('Distribution, licensing and demo checks passed.');
