// SPDX-License-Identifier: MPL-2.0
import { QuantityType } from '@ifc-lite/data';
import {
  EntityExtractor,
  extractEntityAttributesOnDemand,
  extractClassificationsOnDemand,
  extractPropertiesOnDemand,
  extractTypePropertiesOnDemand,
  mergeInheritedPropertySets,
  extractQuantitiesOnDemand,
  extractRelationshipsOnDemand,
  extractGroupMembersOnDemand,
  type IfcDataStore,
} from '@ifc-lite/parser';

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
}

function displayValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'string') return escapeHtml(value);
  if (typeof value === 'number' || typeof value === 'boolean') return escapeHtml(String(value));
  if (Array.isArray(value)) return value.map(displayValue).join(', ');
  return escapeHtml(JSON.stringify(value) ?? String(value));
}

function infoRows(rows: Array<[string, unknown]>) {
  const available = rows.filter(([, value]) => value !== null && value !== undefined && value !== '');
  return available.length
    ? `<dl class="info-list">${available.map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${displayValue(value)}</dd></div>`).join('')}</dl>`
    : '<p>Inga ytterligare uppgifter registrerade.</p>';
}

function panelSection(title: string, content: string, error?: unknown) {
  if (!content && !error) return '';
  const body = error
    ? `<p class="panel-error">Kunde inte läsa denna kategori: ${displayValue(error instanceof Error ? error.message : String(error))}</p>`
    : content;
  return `<details class="property-section" open><summary>${escapeHtml(title)}</summary><div class="section-content">${body}</div></details>`;
}

function renderPropertySets(sets: Array<{ name: string; globalId?: string; properties: Array<{ name: string; value: unknown; unit?: string; type?: number; dataType?: string; values?: string[]; members?: Array<{ name: string; value: unknown; unit?: string }> }> }>, ownSets: typeof sets) {
  const direct = new Set(ownSets.flatMap((set) => set.properties));
  return sets.map((set) => {
    return `<details class="data-set"><summary>${displayValue(set.name)} <span>(${set.properties.length})</span></summary>${set.globalId ? `<p class="set-id">GlobalId: ${displayValue(set.globalId)}</p>` : ''}<ul class="value-list">${set.properties.map((property) => {
      const inherited = !direct.has(property);
      const multipleValues = property.values?.length && property.value !== property.values.join(', ') ? `<ul>${property.values.map((value) => `<li>${displayValue(value)}</li>`).join('')}</ul>` : '';
      return `<li class="property-row"><span class="value-name">${displayValue(property.name)}<small${inherited ? ' class="origin"' : ''}>${inherited ? 'Ärvd från objekttyp' : 'Instans'}</small></span><span class="value-data">${displayValue(property.value)}${property.unit ? ` ${displayValue(property.unit)}` : ''}${property.dataType ? `<small>${displayValue(property.dataType)}</small>` : ''}${multipleValues}${property.members?.length ? `<ul>${property.members.map((member) => `<li>${displayValue(member.name)}: ${displayValue(member.value)}${member.unit ? ` ${displayValue(member.unit)}` : ''}</li>`).join('')}</ul>` : ''}</span></li>`;
    }).join('')}</ul></details>`;
  }).join('');
}

// IFClite 11.4.3 can return zero for a missing mandatory quantity value.
// Check only affected sets, without assuming the parser retained every row.
function renderQuantities(store: IfcDataStore, expressId: number) {
  const sets = extractQuantitiesOnDemand(store, expressId);
  const extractor = new EntityExtractor(store.source);
  function read(id: number) {
    const ref = store.entityIndex.byId.get(id) ?? store.deferredEntityIndex?.get(id);
    return ref && extractor.extractEntity(ref);
  }
  return sets.map((set) => {
    const zeroSources = new Map<string, unknown[]>();
    if (set.quantities.some((q) => q.value === 0)) {
      for (const id of store.onDemandQuantityMap?.get(expressId) ?? []) {
        const source = read(id);
        const ids = source?.attributes[5]; // IfcElementQuantity.Quantities
        if (!set.globalId || source?.attributes[0] !== set.globalId || !Array.isArray(ids)) continue;
        for (const item of ids) {
          const row = typeof item === 'number' && read(item);
          if (!row) continue;
          const key = row.type.toUpperCase() + ':' + row.attributes[0];
          const values = zeroSources.get(key) ?? [];
          values.push(row.attributes[3]); // Value slot of IfcQuantityLength, Area, etc.
          zeroSources.set(key, values);
        }
      }
    }
    const rows = set.quantities.map((quantity) => {
      const type = QuantityType[quantity.type];
      const values = zeroSources.get('IFCQUANTITY' + type?.toUpperCase() + ':' + quantity.name);
      let value = displayValue(quantity.value);
      if (quantity.value === 0 && (values?.length !== 1 || values[0] !== 0)) {
        value = values?.length === 1 && values[0] == null ? '—' : '0 (ej bekräftat i källan)';
      }
      const unit = quantity.explicitUnit ? ` ${displayValue(quantity.explicitUnit)}`
        : quantity.explicitUnitUnresolved ? '<small>Enheten kunde inte lösas</small>' : '';
      return `<li class="property-row"><span class="value-name">${displayValue(quantity.name)}<small>${displayValue(type ?? quantity.type)}</small></span><span class="value-data">${value}${unit}</span></li>`;
    });
    return `<details class="data-set"><summary>${displayValue(set.name)} <span>(${rows.length})</span></summary><ul class="value-list">${rows.join('')}</ul></details>`;
  }).join('');
}

export function renderObjectInformation(store: IfcDataStore, expressId: number) {
  const typeName = store.entities.getExactTypeName?.(expressId) || store.entities.getTypeName(expressId);
  let identity: string;
  try {
    const attributes = extractEntityAttributesOnDemand(store, expressId);
    identity = infoRows([
      ['IFC-klass', typeName], ['Express ID', expressId], ['GlobalId', attributes.globalId],
      ['Name', attributes.name], ['Description', attributes.description],
      ['ObjectType', attributes.objectType], ['Tag', attributes.tag], ['LongName', attributes.longName],
    ]);
  } catch (error) {
    identity = `<p class="panel-error">Kunde inte läsa identitet och attribut: ${displayValue(error instanceof Error ? error.message : String(error))}</p>`;
  }

  let classificationContent = '';
  let classificationError: unknown;
  try {
    const found = extractClassificationsOnDemand(store, expressId);
    const unique = [...new Map(found.map((item) => [JSON.stringify(item), item])).values()];
    classificationContent = unique.length
      ? unique.map((item) => `<article class="classification-card">${infoRows([
          ['Klassificeringssystem', item.system], ['Plats', item.location], ['Klassificeringskod', item.identification],
          ['Benämning', item.name], ['Överordnad klassificering', item.path && item.path.length > 1 ? item.path.slice(0, -1).join(' / ') : undefined], ['Beskrivning', item.description],
        ])}${item.unresolved ? '<p class="panel-note">Klassificeringen finns, men delar av informationen kunde inte lösas.</p>' : ''}</article>`).join('')
      : '';
  } catch (error) { classificationError = error; }

  let propertiesContent = '';
  let propertiesError: unknown;
  try {
    const ownSets = extractPropertiesOnDemand(store, expressId);
    const typeProperties = extractTypePropertiesOnDemand(store, expressId);
    const merged = mergeInheritedPropertySets(ownSets, typeProperties?.properties ?? []);
    propertiesContent = renderPropertySets(merged, ownSets);
  } catch (error) { propertiesError = error; }

  let quantitiesContent = '';
  let quantitiesError: unknown;
  try {
    quantitiesContent = renderQuantities(store, expressId);
  } catch (error) { quantitiesError = error; }

  let typeContent = '';
  let groupContent = '';
  try {
    const { groups, relations = [] } = extractRelationshipsOnDemand(store, expressId);
    typeContent = relations.filter((relation) =>
      relation.relationshipType === 'IfcRelDefinesByType' && relation.direction === 'inverse'
    ).map(({ entity }) => infoRows([
      ['IFC-klass', entity.type], ['Express ID', entity.id],
      ['Name', extractEntityAttributesOnDemand(store, entity.id).name],
    ])).join('');
    const uniqueGroups = [...new Map(groups.map((group) => [group.id, group])).values()];
    if (uniqueGroups.length) {
      groupContent = uniqueGroups.map((group) => {
        const members = extractGroupMembersOnDemand(store, group.id);
        const uniqueMembers = [...new Map(members.map((member) => [member.id, member])).values()];
        return `<article class="classification-card"><h4>${escapeHtml(group.name || '(Namn saknas)')}</h4>${infoRows([
          ['IFC-klass', group.type], ['Express ID', group.id],
        ])}<p class="panel-note">Medlemmar (${uniqueMembers.length}):</p>${uniqueMembers.length
          ? `<ul class="value-list">${uniqueMembers.map((member) => `<li class="property-row"><span class="value-name">${escapeHtml(member.type)}</span><span class="value-data">${member.name ? displayValue(member.name) : '<span class="panel-note">(Namn saknas)</span>'} — #${member.id}${member.id === expressId ? ' <strong>(Markerat objekt)</strong>' : ''}</span></li>`).join('')}</ul>`
          : '<p>Inga medlemmar registrerade.</p>'}</article>`;
      }).join('');
    }
  } catch (error) {
    groupContent = `<p class="panel-error">Kunde inte läsa typ eller grupptillhörighet: ${displayValue(error instanceof Error ? error.message : String(error))}</p>`;
  }
  return [
    panelSection('Identitet och attribut', identity),
    panelSection('Typinformation', typeContent),
    panelSection('Egenskaper (Property Sets)', propertiesContent, propertiesError),
    panelSection('Mängder (Quantity Sets)', quantitiesContent, quantitiesError),
    panelSection('Klassificering', classificationContent, classificationError),
    panelSection('Grupptillhörighet', groupContent),
  ].join('');
}
