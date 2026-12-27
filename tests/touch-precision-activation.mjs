// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { aimPosition, createPress, holdSettings, offsetPx } from '../src/touch-precision.ts';

assert.deepEqual(holdSettings, { durationMs: 1000, tolerancePx: 6 });
const event = { pointerId: 7, isPrimary: true, pointerType: 'touch', clientX: 80, clientY: 100, button: 0 };
const mode = 'distance-mode';
function start(input = event, tool = mode) {
  const press = createPress();
  press.begin(input, tool, 10);
  return press;
}

const hold = start();
assert.equal(hold.advance(mode, 1009.99).phase, 'waiting');
assert.equal(hold.advance(mode, 1010).phase, 'active');
const active = hold.current;
assert.equal(hold.advance(mode, 5010), active);
hold.move({...event, clientX: 180});
assert.equal(hold.current.phase, 'active');
assert.equal(hold.release(event, mode), 'precision');
assert.equal(hold.current, undefined);
assert.equal(hold.release(event, mode), false);
// A slow frame must not turn a completed hold into a tap.
assert.equal(start().release(event, mode), false);
const short = start();
short.advance(mode, 1009);
assert.equal(short.release(event, mode), false);

assert.equal(offsetPx,75);
const rect={left:35,top:50,width:300,height:400};
assert.deepEqual(aimPosition(120,250,rect),{x:120,y:175});
assert.deepEqual(aimPosition(36,51,rect),{x:50,y:65});
assert.deepEqual(aimPosition(333,449,rect),{x:320,y:374});
assert.deepEqual(aimPosition(450,600,rect),{x:320,y:435});
assert.deepEqual(aimPosition(0,0,{...rect,width:14,height:10}),{x:42,y:55});

const edge = start();
edge.move({...event, clientX: 86});
assert.equal(edge.advance(mode, 1010).phase, 'active');
const drag = start();
for (const x of [83,86,86.01,80]) drag.move({...event, clientX: x});
assert.equal(drag.advance(mode, 4010).phase, 'dragged');
assert.equal(drag.release(event, mode), false);
const diagonal = start();
diagonal.move({...event, clientX: 85, clientY: 104});
assert.equal(diagonal.advance(mode, 1010).phase, 'dragged');

for (const time of [100, 1009.99, 1010, 1100]) {
  const press = start();
  press.advance(mode, time);
  press.cancel();
  assert.equal(press.advance(mode, 8000), undefined);
  assert.equal(press.release(event, mode), false);
  press.begin(event, mode, 9000);
  assert.equal(press.advance(mode, 9001).phase, 'waiting');
  press.begin({...event, isPrimary: false, pointerId: 8}, mode, 9002);
  assert.equal(press.advance(mode, 12000), undefined);
  for (const pointerId of [9, 10]) {
    press.begin({...event, isPrimary: false, pointerId}, mode, 12001);
    assert.equal(press.advance(mode, 14000), undefined);
    assert.equal(press.release({...event, pointerId}, mode), false);
  }
  assert.equal(press.release(event, mode), false);
  press.begin(event, mode, 15000);
  press.advance(mode, 16000);
  assert.equal(press.release(event, mode), 'precision');
  assert.equal(press.release(event, mode), false);
}
for (const changed of [null, 'polygon-mode', 'vertical']) {
  const press = start();
  assert.equal(press.advance(changed, 1200), undefined);
  assert.equal(press.release(event, mode), false);
}
for (const input of ['mouse','pen','touch']) {
  const e = {...event, pointerType: input};
  const tool = input === 'touch' ? null : mode;
  const press = start(e, tool);
  assert.equal(press.advance(tool, 2000).phase, 'tap');
  assert.equal(press.release(e, tool), 'tap');
}
console.log('PASS touch precision timing, movement, cancellation, input and release');
