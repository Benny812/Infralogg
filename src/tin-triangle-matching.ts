// SPDX-License-Identifier: MPL-2.0
import { EntityExtractor, type IfcDataStore } from '@ifc-lite/parser';
import { ifcToViewerAxes, totalYupOffset, type RenderFrameInfo } from '@ifc-lite/geometry/world-frame';
import { Vector3, type Mesh } from 'three';
import { createTinReader, type TinFlag, type TinSource } from './tin-representation.js';

const orders = [[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]] as const;
type Order = typeof orders[number];
export type TinFaceMatch = { face: number } & (
  | { status: 'matched'; row: number; flag: number; kind: TinFlag; order: Order; error: number }
  | { status: 'ambiguous' | 'unmatched'; reason: string }
);

export interface TinMeshMatch {
  modelId: symbol;
  occurrenceId: string | number;
  expressId?: number;
  globalId?: string;
  geometryItemId?: number;
  mappedItemId?: number;
  status: 'complete' | 'partial' | 'unsupported' | 'other';
  reason?: string;
  faces: TinFaceMatch[];
  missingRows: number[];
  missingNegativeRows: number[];
  tolerance?: number;
  maxError?: number;
}

// Narrow IFC subset: translations along a local placement chain and a single
// optional planar, uniformly scaled mapping with identity mapping origin.
function placement(store: IfcDataStore, product: number, item: number) {
  const extractor = new EntityExtractor(store.source);
  function attrs(id: unknown, type?: string) {
    if (typeof id !== 'number') throw Error('missing-reference');
    const ref = store.entityIndex.byId.get(id) ?? store.deferredEntityIndex?.get(id);
    const e = ref && extractor.extractEntity(ref);
    if (!e || e.expressId !== id || (type && e.type !== type)) throw Error('unsupported-reference');
    return e.attributes;
  }
  function vector(id: unknown, type = 'IFCCARTESIANPOINT') {
    const v = attrs(id,type)[0];
    if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) throw Error('invalid-vector');
    return new Vector3().fromArray(v as number[]);
  }
  function translation(id: unknown) {
    const [origin,axis,x] = attrs(id,'IFCAXIS2PLACEMENT3D');
    if (axis !== null || x !== null) throw Error('unsupported-placement-axes');
    return vector(origin);
  }
  const p = attrs(product);
  let link = p[5];
  if (link == null) throw Error('missing-placement');
  const offset = new Vector3();
  for (let depth=0; link !== null; depth++) {
    if (depth >= 16) throw Error('placement-depth');
    const [parent,relative] = attrs(link,'IFCLOCALPLACEMENT');
    offset.add(translation(relative));
    link = parent;
  }
  const reps = attrs(p[6],'IFCPRODUCTDEFINITIONSHAPE')[2];
  if (!Array.isArray(reps)) throw Error('missing-representation');
  const bodies = reps.map(id=>attrs(id,'IFCSHAPEREPRESENTATION'))
    .filter(r=>r[1]==='Body' || r[1]==='Surface');
  if (bodies.length !== 1) throw Error('nonunique-body');
  function single(rep: unknown[]) {
    const items = rep[3];
    if (!Array.isArray(items) || items.length !== 1 || typeof items[0] !== 'number')
      throw Error('nonunique-item');
    return items[0];
  }
  const body = bodies[0], id = single(body);
  const context = body[0];
  if (typeof context !== 'number') throw Error('missing-context');
  const contextRef = store.entityIndex.byId.get(context) ?? store.deferredEntityIndex?.get(context);
  const parent = contextRef?.type === 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT'
    ? attrs(context,'IFCGEOMETRICREPRESENTATIONSUBCONTEXT')[6] : context;
  const world = attrs(parent,'IFCGEOMETRICREPRESENTATIONCONTEXT');
  if (world[2] !== 3 || !translation(world[4]).equals(new Vector3())) throw Error('unsupported-world-frame');
  let cos=1, sin=0, scale=1;
  if (id !== item) {
    if (body[2] !== 'MappedRepresentation') throw Error('item-mismatch');
    const [map,target] = attrs(id,'IFCMAPPEDITEM');
    const [origin,shape] = attrs(map,'IFCREPRESENTATIONMAP');
    const source = attrs(shape,'IFCSHAPEREPRESENTATION');
    if (source[0] !== context || single(source) !== item || source[2] !== 'Tessellation' ||
        !translation(origin).equals(new Vector3()))
      throw Error('unsupported-map-source');
    const [a,b,t,s,z] = attrs(target,'IFCCARTESIANTRANSFORMATIONOPERATOR3D');
    const x = vector(a,'IFCDIRECTION').normalize(), y = vector(b,'IFCDIRECTION').normalize();
    if (z !== null || x.z !== 0 || y.z !== 0 || Math.abs(x.x*y.y-x.y*y.x-1)>1e-12 ||
        Math.abs(x.dot(y))>1e-12) throw Error('unsupported-map-axes');
    cos=x.x;
    sin=x.y;
    offset.add(vector(t));
    if (s !== null) {
      if (typeof s !== 'number' || !Number.isFinite(s) || s<=0) throw Error('invalid-scale');
      scale=s;
    }
  } else if (body[2] !== 'Tessellation') throw Error('unsupported-body');
  return {offset, cos, sin, scale, mappedItemId:id===item ? undefined : id};
}

type Triangle = readonly [Vector3,Vector3,Vector3];
function lower([a,b,c]: Triangle) {
  return new Vector3().copy(a).min(b).min(c);
}

// The component-wise minimum moves by at most epsilon on each axis under
// any admissible permutation. Search every cell intersecting that interval.
function compare(source: TinSource, mesh: Mesh, point: (p: readonly number[])=>Vector3) {
  const {index,attributes:{position}} = mesh.geometry;
  if (!position || position.itemSize !== 3 || (index && index.itemSize !== 1) ||
      (index?.count ?? position.count)%3) throw Error('invalid-buffer');
  const matrix = mesh.matrixWorld;
  if (!matrix.elements.every(Number.isFinite) || !matrix.clone().setPosition(0,0,0).equals(matrix.clone().identity()) ||
      (mesh as Mesh & {isInstancedMesh?:boolean}).isInstancedMesh) throw Error('unsupported-mesh');
  let magnitude=0;
  const vertices: Vector3[]=[];
  for (let i=0;i<position.count;i++) {
    const v = new Vector3().fromBufferAttribute(position,i);
    magnitude=Math.max(magnitude,v.length());
    vertices.push(v.applyMatrix4(matrix));
  }
  const tolerance=Math.max(1e-6,2e-7*magnitude);
  if (!Number.isFinite(tolerance) || tolerance>1e-3) throw Error('precision-limit');
  const cell=(n:number)=>Math.floor(n/(4*tolerance));
  const key=(x:number,y:number,z:number)=>x+','+y+','+z;
  const buckets=new Map<string,number[]>(), points: Vector3[]=[], triangles: Triangle[]=[];
  for (const r of source.rows) {
    if (!r.resolved || !r.points) throw Error('missing-points');
    const get=(k:number)=>points[r.resolved![k]] ??= point(r.points![k]);
    const tri: Triangle=[get(0),get(1),get(2)];
    triangles.push(tri);
    const p=lower(tri);
    const k=key(cell(p.x),cell(p.y),cell(p.z));
    const bucket=buckets.get(k);
    if (bucket && bucket.length>=128) throw Error('dense-candidates');
    if (bucket) bucket.push(r.row);
    else buckets.set(k,[r.row]);
  }
  function find(face:number): TinFaceMatch {
    const get=(k:number)=>vertices[index ? index.getX(3*face+k) : 3*face+k];
    const tri: Triangle=[get(0),get(1),get(2)];
    if (!tri.every(v=>v && Number.isFinite(v.lengthSq()))) throw Error('invalid-vertex');
    const p=lower(tri);
    if (p.length()/tolerance>1e14) throw Error('precision-limit');
    let hit: TinFaceMatch | undefined;
    for (let x=cell(p.x-tolerance);x<=cell(p.x+tolerance);x++)
      for (let y=cell(p.y-tolerance);y<=cell(p.y+tolerance);y++)
        for (let z=cell(p.z-tolerance);z<=cell(p.z+tolerance);z++) {
          const bucket=buckets.get(key(x,y,z));
          if (!bucket) continue;
          for (const row of bucket) {
            const candidate=triangles[row];
            for (const order of orders) {
              let error=0;
              for (let i=0;i<3 && error<=tolerance;i++)
                error=Math.max(error,tri[i].distanceTo(candidate[order[i]]));
              if (!(error<=tolerance)) continue;
              if (hit) return {face,status:'ambiguous',reason:'multiple-candidates'};
              const r=source.rows[row];
              hit={face,status:'matched',row,order,error,kind:r.kind,flag:r.flag as number};
            }
          }
        }
    return hit ?? {face,status:'unmatched',reason:'no-candidate'};
  }
  const faces: TinFaceMatch[]=[];
  const uses=new Uint32Array(source.rows.length);
  for (let i=0;i<(index?.count ?? position.count)/3;i++) {
    const hit=find(i);
    faces.push(hit);
    if (hit.status==='matched') uses[hit.row]++;
  }
  let maxError=0;
  for (const hit of faces) if (hit.status==='matched') {
    if (uses[hit.row]>1) faces[hit.face]={face:hit.face,status:'ambiguous',reason:'row-reused'};
    else maxError=Math.max(maxError,hit.error);
  }
  const missingRows:number[]=[], missingNegativeRows:number[]=[];
  for (const r of source.rows) if (uses[r.row]!==1)
    (r.kind==='hole'||r.kind==='void' ? missingNegativeRows : missingRows).push(r.row);
  return {faces,missingRows,missingNegativeRows,tolerance,maxError};
}

/** One matcher per store. Call with an updated world matrix and the final IFClite frame. */
export function createTinMatcher(store: IfcDataStore, reader = createTinReader(store)) {
  function match(mesh: Mesh, frame: RenderFrameInfo | null): TinMeshMatch {
    const {expressId,geometryItemId}=mesh.userData;
    const result=reader.read({expressId,geometryItemId,occurrenceId:mesh.uuid});
    const base: TinMeshMatch={modelId:result.modelId,occurrenceId:mesh.uuid,expressId,geometryItemId,
      globalId:result.globalId,status:'unsupported',faces:[],missingRows:[],missingNegativeRows:[]};
    if (result.identification==='other') return {...base,status:'other'};
    if (result.identification!=='tin' || !result.globalId || !frame)
      return {...base,reason:'missing-identity-or-frame'};
    const source=result.source;
    if (source.diagnostics.some(d=>d.code!=='duplicate' && d.code!=='oneSided'))
      return {...base,reason:'unverified-source'};
    try {
      const {offset,cos,sin,scale,mappedItemId}=placement(store,expressId,source.id);
      const unit=store.lengthUnitScale, shift=totalYupOffset(frame);
      if (!unit || unit<=0 || ![unit,shift.x,shift.y,shift.z].every(Number.isFinite))
        throw Error('invalid-frame');
      const matches=compare(source,mesh,([x,y,z])=>{
        const v=ifcToViewerAxes({x:offset.x+scale*(cos*x-sin*y),y:offset.y+scale*(sin*x+cos*y),z:offset.z+scale*z});
        return new Vector3(v.x*unit-shift.x,v.y*unit-shift.y,v.z*unit-shift.z);
      });
      const complete=source.status==='valid' && !matches.missingRows.length && !matches.missingNegativeRows.length &&
        matches.faces.every(f=>f.status==='matched');
      return {...base,...matches,mappedItemId,status:complete?'complete':'partial'};
    } catch (e) {
      return {...base,reason:e instanceof Error ? e.message : 'unreadable-placement'};
    }
  }
  return {match,clear:reader.clear};
}
