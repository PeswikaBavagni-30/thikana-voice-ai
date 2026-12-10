import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseCommands } from '../client/src/voice/commands.js';

describe('dispatcher voice commands', () => {
  it('splits a chain into ordered actions', () => {
    assert.deepEqual(parseCommands('Confirm location and assign ambulance A.'), [{ type: 'confirm' }, { type: 'assign', unit: 'A' }]);
  });
  it('assign without a unit means the recommended one', () => {
    assert.deepEqual(parseCommands('send the ambulance'), [{ type: 'assign', unit: null }]);
  });
  it('moves the pin along the road', () => {
    assert.deepEqual(parseCommands('move the pin 200 metres towards Silk Board, then confirm'),
      [{ type: 'movePin', meters: 200, towards: 'silk board' }, { type: 'confirm' }]);
    assert.equal(parseCommands('shift pin 1 km towards Hosur')[0].meters, 1000);
  });
  it('other commands and unknown text', () => {
    assert.equal(parseCommands('not right')[0].type, 'notRight');
    assert.equal(parseCommands('new call')[0].type, 'newCall');
    assert.equal(parseCommands('cancel the job')[0].type, 'cancelJob');
    assert.equal(parseCommands('zoom to the pin')[0].type, 'zoom');
    assert.equal(parseCommands('order pizza')[0].type, 'unknown');
  });
});
