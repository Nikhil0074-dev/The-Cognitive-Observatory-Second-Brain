import { test } from 'node:test'; import assert from 'node:assert';
import { need } from './roles';
test('role hierarchy: viewer < editor < owner', () => {
  assert.doesNotThrow(() => need({ user: { role: 'owner' } }, 'editor')); assert.doesNotThrow(() => need({ user: { role: 'editor' } }, 'editor'));
  assert.throws(() => need({ user: { role: 'viewer' } }, 'editor')); assert.throws(() => need({ user: { role: 'editor' } }, 'owner')); assert.throws(() => need({ user: {} }, 'viewer'));
});
