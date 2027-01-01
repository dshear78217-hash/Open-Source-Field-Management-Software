import {test} from 'node:test';
import assert from 'node:assert/strict';
import {recovery} from '../public/recovery.js';

class Store {
  setItem(k,v) { this[k] = v; }
  getItem(k) { return this[k] ?? null; }
  removeItem(k) { delete this[k]; }
}
function reset() {
  globalThis.window = globalThis;
  globalThis.sessionStorage = new Store();
  globalThis.localStorage = new Store();
}
test('tab drafts survive refresh and stay scoped to the employee and installation', () => {
  reset();
  const a = recovery('/fsm', 4);
  a.draft('customer').write({name:'Example'});
  assert.equal(recovery('/fsm', 4).draft('customer').read().name, 'Example');
  assert.equal(recovery('/fsm', 5).draft('customer').read(), undefined);
  assert.equal(recovery('', 4).draft('customer').read(), undefined);
  assert.equal(Object.keys(localStorage).length, 0);
  a.draft('customer').remove();
  assert.equal(recovery('/fsm', 4).draft('customer').read(), undefined);
});
test('private device drafts survive tab closure and expire or clear on sign-out', () => {
  reset();
  const a = recovery('', 3);
  a.trust(true);
  a.draft('items:9').write([1,2]);
  globalThis.sessionStorage = new Store();
  assert.deepEqual(recovery('',3).draft('items:9').read(),[1,2]);
  const key = Object.keys(localStorage).find(k => k.endsWith('items:9'));
  localStorage[key] = JSON.stringify({expires:1,value:[1,2]});
  assert.equal(recovery('',3).draft('items:9').read(),undefined);
  a.draft('other').write('sensitive');
  a.clear();
  assert.equal(Object.keys(localStorage).length,0);
});
