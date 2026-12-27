// SPDX-License-Identifier: MPL-2.0
import type { IfcDataStore } from '@ifc-lite/parser';
import * as metadata from './model-metadata.js';
import { readReferenceSystems } from './spatial-metadata.js';

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function row(list: HTMLElement, label: string, values: metadata.Value[]) {
  const line = element('div');
  const term = element('dt', label);
  const content = element('dd');
  for (const { text, status } of values) {
    const item = element('div');
    if (status) item.append(element('em', status + (text ? ' · ' : '')));
    item.append(text);
    content.append(item);
  }
  line.append(term, content);
  list.append(line);
}

function render(store: IfcDataStore, fileName: string) {
  const fields = metadata.readHeader(store);
  const card = element('dl');
  card.className = 'model-card';
  row(card,'Aktuellt filnamn',[metadata.scalar(fileName)]);
  row(card,'IFC-schema',fields.SchemaIdentifiers);

  const file = element('dl');
  file.className = 'info-list';
  const { FILE_DESCRIPTION, FILE_NAME } = metadata.headerGroups;
  for (const [key,label] of Object.entries({...FILE_DESCRIPTION,...FILE_NAME})) row(file,label,fields[key]);

  const systems = element('dl');
  systems.className = 'info-list';
  const {names,datums} = readReferenceSystems(store,metadata);
  row(systems,'Koordinatsystem',names);
  row(systems,'Höjddatum',datums);
  return [card,element('h3','Filinformation'),file,element('h3','Referenssystem'),systems];
}

export function createModelInfoPanel() {
  const content = document.querySelector<HTMLElement>('#model-info-panel .app-info-content')!;
  let pending: (() => HTMLElement[]) | undefined;
  document.getElementById('model-info-toggle')!.addEventListener('click', () => {
    if (!pending) return;
    try {
      content.replaceChildren(...pending());
      pending = undefined;
    } catch (error) {
      content.textContent = 'Modellinformation är inte tillgänglig.';
      console.warn('Kunde inte läsa modellinformation', error);
    }
  });
  return {
    bind(store: IfcDataStore, name: string) {
      content.replaceChildren();
      pending = () => render(store, name);
    },
    clear() {
      pending = undefined;
      content.replaceChildren();
    },
  };
}
