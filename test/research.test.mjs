import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './_load-ts.mjs';

const { parseShowrunnerJson } = await loadTs('src/server/showrunner.ts');
const base = { scene_summary: null, clocks: [], pressures: [], npc_updates: [], offscreen_events: [] };

describe('Showrunner research', () => {
    it('keeps one trimmed query, from a string or the first of a list', () => {
        assert.equal(parseShowrunnerJson(JSON.stringify({ ...base, research: '  Rouen  cathedral spire height ' })).research, 'Rouen cathedral spire height');
        assert.equal(parseShowrunnerJson(JSON.stringify({ ...base, research: ['flintlock reload time', 'x'] })).research, 'flintlock reload time');
    });
    it('is null when absent, empty or not text', () => {
        assert.equal(parseShowrunnerJson(JSON.stringify(base)).research, null);
        assert.equal(parseShowrunnerJson(JSON.stringify({ ...base, research: '' })).research, null);
        assert.equal(parseShowrunnerJson(JSON.stringify({ ...base, research: 42 })).research, null);
        assert.equal(parseShowrunnerJson(JSON.stringify({ ...base, research: 'null' })).research, null);
        assert.equal(parseShowrunnerJson(JSON.stringify({ ...base, research: '<query or null>' })).research, null);
    });
});
