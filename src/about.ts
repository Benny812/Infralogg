// SPDX-License-Identifier: MPL-2.0
declare const __APP_INFO__: {
  version: string;
  sourceUrl: string;
  components: { name: string; version: string; license: string }[];
};

export function populateAbout() {
  document.getElementById('app-version')!.textContent = __APP_INFO__.version;
  if (__APP_INFO__.sourceUrl) {
    const link = document.createElement('a');
    link.href = __APP_INFO__.sourceUrl;
    link.textContent = 'Källkod för version ' + __APP_INFO__.version;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    document.getElementById('app-source')!.replaceChildren(link);
  }
  const list = document.getElementById('app-components')!;
  for (const { name, version, license } of __APP_INFO__.components) {
    const item = document.createElement('li');
    const terms = document.createElement('small');
    terms.textContent = license;
    item.append(`${name} ${version}`, terms);
    list.append(item);
  }
}
