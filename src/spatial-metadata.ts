// SPDX-License-Identifier: MPL-2.0
import { getSchemaRegistryForVersion, type IfcDataStore } from '@ifc-lite/parser';
import type { Value } from './model-metadata.js';

type Reader = Pick<typeof import('./model-metadata.js'), 'tokens' | 'literal'>;
type RecordData = { kind: string; args: Record<string, string> };
const ref = (s = '') => /^#\d+$/.test(s) ? Number(s.slice(1)) : 0;

export function readReferenceSystems(store: IfcDataStore, {tokens, literal}: Reader) {
  const names: Value[] = [], datums: Value[] = [];
  const missing = (status: string): Value => ({ text:'', status });
  const result = (status: string) => ({
    names: names.length ? names : [missing(status)],
    datums: datums.length ? datums : [missing(status)],
  });
  if (store.schemaVersion === 'IFC5') return result('Ej tillgängligt');
  const registry = getSchemaRegistryForVersion(store.schemaVersion);
  const classes = new Map(Object.values(registry.entities).map(c => [c.name.toUpperCase(), c]));
  const legacy = store.schemaVersion === 'IFC2X3';
  const kinds = legacy ? ['IFCPROJECT','IFCRELAGGREGATES','IFCRELDEFINESBYPROPERTIES']
    : ['IFCPROJECT','IFCGEOMETRICREPRESENTATIONSUBCONTEXT','IFCMAPCONVERSION','IFCMAPCONVERSIONSCALED','IFCRIGIDOPERATION'];
  const ids = new Map(kinds.map(kind => [kind,new Set(store.entityIndex.byType.get(kind))]));
  for (const item of store.deferredEntityIndex?.values() ?? []) ids.get(item.type)?.add(item.expressId);
  const lookup = (id:number) => store.entityIndex.byId.get(id) ?? store.deferredEntityIndex?.get(id);
  function read(id: number): RecordData | undefined {
    const item = lookup(id);
    const cls = item && classes.get(item.type);
    if (!item || !cls?.allAttributes) return;
    const raw = store.source.decodeUtf8(item.byteOffset, item.byteOffset + item.byteLength);
    const parts = tokens(raw.slice(raw.indexOf('(')+1,raw.lastIndexOf(')')));
    return { kind:cls.name, args:Object.fromEntries(cls.allAttributes.map((a,i)=>[a.name,parts[i]])) };
  }
  function refs(s = '') {
    return s.startsWith('(') ? tokens(s.slice(1,-1)).map(ref).filter(Boolean) : [];
  }
  function add(list: Value[], raw?: string) {
    const v = !raw ? missing('Ej tillgängligt') : raw === '$' ? missing('Ej angivet') :
      raw === '*' ? missing('Härlett (*)') : literal(raw);
    if (!list.some(x => x.text === v.text && x.status === v.status)) list.push(v);
  }
  // Expand inverse links once, including nested sites or contexts. A cycle cannot enqueue an ID twice.
  const children = new Map<number,number[]>();
  function link(parent:number, child:number) {
    if (!parent || !child) return;
    if (!children.has(parent)) children.set(parent,[]);
    children.get(parent)!.push(child);
  }
  function expand(roots:Set<number>) {
    for (const id of roots) for (const child of children.get(id) ?? []) roots.add(child);
  }
  try {
    const projects = ids.get('IFCPROJECT')!;
    if (legacy) {
      for (const id of ids.get('IFCRELAGGREGATES')!) {
        const a = read(id)?.args;
        for (const child of refs(a?.RelatedObjects))
          if (lookup(child)?.type === 'IFCSITE') link(ref(a?.RelatingObject),child);
      }
      const owners = new Set(projects);
      expand(owners);
      for (const id of ids.get('IFCRELDEFINESBYPROPERTIES')!) {
        const a = read(id)?.args;
        if (!refs(a?.RelatedObjects).some(n=>owners.has(n))) continue;
        const set = read(ref(a?.RelatingPropertyDefinition));
        if (set?.kind !== 'IfcPropertySet' || !/^epSet_ProjectedCRS$/i.test(literal(set.args.Name ?? '').text)) continue;
        for (const p of refs(set.args.HasProperties)) {
          const prop = read(p);
          if (prop?.kind !== 'IfcPropertySingleValue') continue;
          const key = literal(prop.args.Name ?? '').text.toLowerCase();
          const raw = prop.args.NominalValue?.replace(/^IFC\w+\((.*)\)$/is,'$1');
          if (key === 'name') add(names,raw);
          if (key === 'verticaldatum') add(datums,raw);
        }
      }
    } else {
      const sources = new Set<number>();
      for (const id of projects) for (const n of refs(read(id)?.args.RepresentationContexts)) {
        if (['IFCGEOMETRICREPRESENTATIONCONTEXT','IFCGEOMETRICREPRESENTATIONSUBCONTEXT'].includes(lookup(n)?.type ?? ''))
          sources.add(n);
      }
      for (const id of ids.get('IFCGEOMETRICREPRESENTATIONSUBCONTEXT')!)
        link(ref(read(id)?.args.ParentContext),id);
      for (const kind of ['IFCMAPCONVERSION','IFCMAPCONVERSIONSCALED','IFCRIGIDOPERATION']) {
        for (const id of ids.get(kind)!) {
          const a = read(id)?.args;
          link(ref(a?.SourceCRS),ref(a?.TargetCRS));
        }
      }
      expand(sources);
      for (const id of sources) {
        const type = lookup(id)?.type;
        if (type !== 'IFCPROJECTEDCRS' && type !== 'IFCGEOGRAPHICCRS') continue;
        const crs = read(id);
        if (!crs) continue;
        add(names,crs.args.Name);
        if ('VerticalDatum' in crs.args) add(datums,crs.args.VerticalDatum);
      }
    }
    return result('Ej angivet');
  } catch {
    return result('Ej tillgängligt');
  }
}
