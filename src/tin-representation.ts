// SPDX-License-Identifier: MPL-2.0
import { EntityExtractor, getRawNamedAttributes, type IfcDataStore } from '@ifc-lite/parser';

const tinType = 'IFCTRIANGULATEDIRREGULARNETWORK';
const otherTypes = new Set(['IFCTRIANGULATEDFACESET', 'IFCPOLYGONALFACESET',
  'IFCSHELLBASEDSURFACEMODEL', 'IFCFACEBASEDSURFACEMODEL', 'IFCEXTRUDEDAREASOLID']);

type Triple<T> = readonly [T, T, T];
type Point = Triple<number>;
const edges = [[], [1], [2], [1,2], [3], [1,3], [2,3], [1,2,3]] as const;
export type TinFlag = 'terrain' | 'marked' | 'hole' | 'void' | 'unknown';

export function classifyTinFlag(value: unknown): TinFlag {
  if (value === -2) return 'void';
  if (value === -1) return 'hole';
  if (value === 0) return 'terrain';
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 7
    ? 'marked' : 'unknown';
}

export interface TinOccurrence {
  readonly geometryItemId?: number;
  readonly expressId?: number;
  readonly occurrenceId: string | number;
  readonly mappedItemId?: number;
}

export type TinAttributes = Readonly<Record<'Coordinates' | 'CoordList' | 'Normals' |
  'Closed' | 'CoordIndex' | 'PnIndex' | 'Flags', unknown>>;

export interface TinRow {
  /** Zero-based source row. Both coordinate index lists retain IFC's one-based numbering. */
  readonly row: number;
  readonly coordIndex: unknown;
  readonly resolved?: Triple<number>;
  /** Original CoordList entries, in local IFC axes and native length units. */
  readonly points?: Triple<Point>;
  readonly flag: unknown;
  readonly kind: TinFlag;
  readonly edgeNumbers: readonly number[] | null;
  readonly geometry: 'ok' | 'invalid' | 'unverified';
}

const messages = {
  identity: 'Källrepresentationen kunde inte identifieras.',
  unreadable: 'Källinformationen kunde inte läsas.',
  missing: 'Obligatoriskt attribut saknas.',
  empty: 'Listan är tom.',
  type: 'Ogiltig datatyp.',
  reference: 'Referensen avser fel IFC-typ.',
  coordinate: 'Punkten måste innehålla tre ändliga koordinater.',
  normal: 'Ogiltig normalvektor.',
  closed: 'TIN måste vara öppen enligt NotClosed.',
  closedUnknown: 'Öppen yta kunde inte bekräftas.',
  row: 'Triangelraden måste innehålla tre positiva heltalsindex.',
  index: 'CoordIndex ligger utanför den adresserade listan.',
  pn: 'PnIndex hänvisar inte till en giltig punkt.',
  few: 'För få flaggor för antalet triangelrader.',
  many: 'För många flaggor för antalet triangelrader.',
  integer: 'Flaggan är inget heltal.',
  positive: 'Odokumenterat positivt flaggvärde.',
  negative: 'Odokumenterat negativt flaggvärde.',
  degenerate: 'Triangelns horisontella projektion har nollarea.',
  precision: 'Orienteringen kan inte avgöras med tillräcklig precision.',
  clockwise: 'Triangeln är medurs sedd ovanifrån.',
  duplicate: 'Triangeln sammanfaller med en tidigare rad.',
  oneSided: 'Delad kant med alla kanter markerade på ena sidan och inga på den andra.',
} as const;

export interface TinDiagnostic {
  readonly code: keyof typeof messages;
  readonly message: string;
  readonly category: 'formal' | 'semantic' | 'geometry' | 'unverified';
  readonly attribute?: keyof TinAttributes;
  /** Zero-based entry in the indicated attribute. */
  readonly index?: number;
}

export interface TinSource {
  readonly id: number;
  readonly attributes: TinAttributes;
  readonly rows: readonly TinRow[];
  readonly counts: Readonly<Record<'stored' | 'terrain' | 'hole' | 'void' | 'marked' | 'unknown', number>>;
  readonly status: 'valid' | 'invalid' | 'unverified';
  readonly diagnostics: readonly TinDiagnostic[];
}

export type TinResult = TinOccurrence & {
  readonly modelId: symbol;
  readonly globalId?: string;
  readonly type?: string;
} & (
  | { readonly identification: 'tin'; readonly source: TinSource }
  | { readonly identification: 'other'; readonly status: 'not-applicable' }
  | { readonly identification: 'unknown'; readonly status: 'unverified'; readonly diagnostics: readonly TinDiagnostic[] }
);

function positive(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
}
function triple(v: unknown): v is Point {
  return Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
}

function validate(id: number, a: TinAttributes, diagnostics: TinDiagnostic[]): TinSource {
  function issue(code: TinDiagnostic['code'], category: TinDiagnostic['category'],
    attribute: keyof TinAttributes, index?: number) {
    diagnostics.push({ code, message: messages[code], category, attribute, index });
  }
  function list(key: keyof TinAttributes, optional = false): unknown[] | undefined {
    const value = a[key];
    if (value == null) {
      if (!optional && !diagnostics.some(d => d.attribute === key)) issue('missing', 'formal', key);
    } else if (!Array.isArray(value)) issue('type', 'formal', key);
    else {
      if (!value.length) issue('empty', 'formal', key);
      return value;
    }
  }
  const coords = list('CoordList'), faces = list('CoordIndex'), flags = list('Flags');
  const pn = list('PnIndex', true), normals = list('Normals', true);
  coords?.forEach((p,i) => { if (!triple(p)) issue('coordinate','formal','CoordList',i); });
  normals?.forEach((n,i) => { if (!triple(n)) issue('normal','formal','Normals',i); });
  pn?.forEach((n,i) => {
    if (!positive(n)) issue('pn','formal','PnIndex',i);
    else if (coords && n > coords.length) issue('pn','semantic','PnIndex',i);
  });
  if (a.Closed == null) {
    if (!diagnostics.some(d=>d.attribute === 'Closed')) issue('closedUnknown','unverified','Closed');
  }
  else if (a.Closed === true || a.Closed === '.T.') issue('closed','formal','Closed');
  else if (a.Closed !== false && a.Closed !== '.F.') issue('type','formal','Closed');
  if (flags && faces && flags.length !== faces.length)
    issue(flags.length < faces.length ? 'few' : 'many','semantic','Flags');
  flags?.forEach((f,i) => {
    if (typeof f !== 'number' || !Number.isInteger(f)) issue('integer','formal','Flags',i);
    else if (f < -2 || f > 7) issue(f < 0 ? 'negative' : 'positive','semantic','Flags',i);
  });

  // Canonicalise exact coordinates once. Equal positions may use different IFC indices.
  const ids = new Map<string,number>();
  const pointIds = coords?.map((p,i) => {
    if (!triple(p)) return -1;
    const key = p.join(',');
    if (!ids.has(key)) ids.set(key,i);
    return ids.get(key)!;
  });
  const seen = new Map<string,number>();
  const ambiguous = new Set<number>();
  const rows: TinRow[] = [];
  const counts = { stored: faces?.length ?? 0, terrain: 0, hole: 0, void: 0, marked: 0, unknown: 0 };
  // Only 0 versus 7 is unambiguous without assigning edge numbers to corner pairs.
  const shared = flags?.includes(7) && flags.includes(0) ? new Map<string,number>() : undefined;
  for (const [row, raw] of (faces ?? []).entries()) {
    const flag = flags?.[row], kind = classifyTinFlag(flag);
    const edgeNumbers = kind === 'terrain' || kind === 'marked' ? edges[flag as number] : null;
    if (kind !== 'terrain') counts[kind]++;
    const base = { row, coordIndex: raw, flag, kind, edgeNumbers };
    if (!Array.isArray(raw) || raw.length !== 3 || !raw.every(positive)) {
      issue('row','formal','CoordIndex',row);
      rows.push({ ...base, geometry:'invalid' });
      continue;
    }
    const target = a.PnIndex == null ? coords : pn;
    if (!target || !coords || !pointIds) {
      rows.push({ ...base, geometry:'unverified' });
      continue;
    }
    if (raw.some(n => n > target.length)) {
      issue('index','semantic','CoordIndex',row);
      rows.push({ ...base, geometry:'invalid' });
      continue;
    }
    const resolved = pn ? raw.map(n => pn[n-1]) : raw;
    if (!resolved.every(n => positive(n) && n <= coords.length)) {
      rows.push({ ...base, geometry:'invalid' });
      continue;
    }
    const indices = resolved as [number,number,number];
    const points = indices.map(n => coords[n-1]);
    if (!points.every(triple)) {
      rows.push({ ...base, resolved: indices, geometry:'invalid' });
      continue;
    }
    const [a0,b,c] = points;
    const left = (b[0]-a0[0])*(c[1]-a0[1]), right = (b[1]-a0[1])*(c[0]-a0[0]);
    const det = left-right;
    let geometry: TinRow['geometry'] = 'ok';
    if (!Number.isFinite(det) || (det !== 0 && Math.abs(det) <=
      4*Number.EPSILON*(Math.abs(left)+Math.abs(right)))) {
      geometry = 'unverified';
      issue('precision','unverified','CoordIndex',row);
    } else if (det <= 0) {
      geometry = 'invalid';
      if (det === 0) issue('degenerate','geometry','CoordIndex',row);
      else issue('clockwise','semantic','CoordIndex',row);
    }
    const key = indices.map(n => pointIds[n-1]).sort((x,y)=>x-y).join(',');
    const first = seen.get(key);
    if (first !== undefined) {
      issue('duplicate','geometry','CoordIndex',row);
      ambiguous.add(first);
      ambiguous.add(row);
    } else seen.set(key,row);
    if (shared && (flag === 0 || flag === 7)) {
      for (let k=0;k<3;k++) {
        const u=indices[k], v=indices[(k+1)%3];
        const pair = Math.min(u,v)+','+Math.max(u,v);
        if (shared.get(pair) === 7-flag) issue('oneSided','unverified','Flags',row);
        shared.set(pair,flag);
      }
    }
    rows.push({ ...base, resolved: indices, points: points as [Point,Point,Point], geometry });
  }
  for (const i of ambiguous) rows[i] = { ...rows[i], geometry:'invalid' };
  for (const r of rows) if (r.geometry === 'ok' && r.edgeNumbers !== null) counts.terrain++;
  const status = diagnostics.some(d=>d.category !== 'unverified') ? 'invalid'
    : diagnostics.length ? 'unverified' : 'valid';
  return { id, attributes:a, rows, counts, status, diagnostics };
}

// One reader per open model. Treat the cached source and all raw arrays as read-only.
export function createTinReader(store: IfcDataStore) {
  const modelId = Symbol('IFC');
  const cache = new Map<number,TinSource>();
  const extractor = new EntityExtractor(store.source);
  function lookup(id: number) {
    return store.entityIndex.byId.get(id) ?? store.deferredEntityIndex?.get(id);
  }
  function attributes(id: number, type: string): Record<string,unknown> | undefined {
    try {
      const ref = lookup(id);
      const entity = ref && extractor.extractEntity(ref);
      if (store.schemaVersion !== 'IFC5' && entity?.type === type && entity.expressId === id)
        return Object.fromEntries(getRawNamedAttributes(entity,store.schemaVersion).map(a=>[a.name,a.raw]));
    } catch { /* No verified attributes available. */ }
  }
  function load(id: number): TinSource {
    const data = attributes(id,tinType);
    const diagnostics: TinDiagnostic[] = [];
    function problem(attribute: keyof TinAttributes, code: TinDiagnostic['code'], category: TinDiagnostic['category']) {
      diagnostics.push({attribute,code,category,message:messages[code]});
    }
    const { Coordinates, Normals, Closed, CoordIndex, PnIndex, Flags } = data ?? {};
    let CoordList: unknown;
    if (!data) {
      for (const key of ['Coordinates','CoordList','CoordIndex','Flags','Normals','PnIndex','Closed'] as const)
        problem(key,'unreadable','unverified');
    } else if (!positive(Coordinates)) {
      problem('Coordinates',Coordinates == null ? 'missing' : 'type','formal');
      problem('CoordList','unreadable','unverified');
    } else {
      const type = lookup(Coordinates)?.type;
      if (type !== 'IFCCARTESIANPOINTLIST3D') {
        problem('Coordinates',type ? 'reference' : 'unreadable',type ? 'formal' : 'unverified');
        problem('CoordList','unreadable','unverified');
      } else {
        const points = attributes(Coordinates,type);
        if (!points) problem('CoordList','unreadable','unverified');
        CoordList = points?.CoordList;
      }
    }
    return validate(id,{Coordinates,CoordList,Normals,Closed,CoordIndex,PnIndex,Flags},diagnostics);
  }
  function read(input: TinOccurrence): TinResult {
    const id = input.geometryItemId;
    const ref = positive(id) ? lookup(id) : undefined;
    const type = ref?.type;
    let globalId: string | undefined;
    if (positive(input.expressId)) {
      const product = lookup(input.expressId);
      try {
        const value = product && extractor.extractAttribute(product,0);
        if (typeof value === 'string' && /^[0-3][0-9A-Za-z_$]{21}$/.test(value)) globalId = value;
      } catch { /* Optional product metadata. */ }
    }
    const occurrence = {...input,modelId,globalId,type};
    if (positive(id) && ref?.expressId === id && type) {
      if (type === tinType) {
        let source = cache.get(id);
        if (!source) {
          source = load(id);
          if (!source.diagnostics.some(d=>d.code==='unreadable')) cache.set(id,source);
        }
        return {...occurrence,identification:'tin',source};
      }
      if (otherTypes.has(type)) return {...occurrence,identification:'other',status:'not-applicable'};
    }
    return {...occurrence,identification:'unknown',status:'unverified',
      diagnostics:[{code:'identity',category:'unverified',message:messages.identity}]};
  }
  return { read, clear: () => cache.clear() };
}
