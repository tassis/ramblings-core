import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftArgs, draftInput } from '../drafting.ts';

test('draft operations keep literal content and reject execution operations', () => {
  const id = '995b7d89-244a-47de-ba09-e94e20486084';
  const input = draftInput.parse({action:{operation:'write_document',id,kind:'brief',markdown:'--literal'}});
  assert.deepEqual(draftArgs(input,'/project'),['artifact','write','--project','/project','--',id,'brief','--literal']);
  assert.equal(draftInput.safeParse({action:{operation:'confirm',id}}).success,false);
  assert.equal(draftInput.safeParse({action:{operation:'write_document',id,kind:'../file',markdown:'x'}}).success,false);
});
