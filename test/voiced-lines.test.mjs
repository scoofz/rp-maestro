import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './_load-ts.mjs';

const { DEFAULT_SETTINGS } = await loadTs('src/shared/constants.ts');
const { findVoicedLines, renderGmContext } = await loadTs('src/server/prompt.ts');

describe('lines the player voices for other characters', () => {
    it('finds speech tags after or before a line, EN and FR', () => {
        const aoi = "She pulls back. 'Then let me prove it,' she says, her voice soft but firm. 'Come home with me, Tom.'";
        assert.equal(findVoicedLines(aoi, 'Tom').length, 1);
        assert.match(findVoicedLines(aoi, 'Tom')[0], /prove it,' she says/);
        assert.equal(findVoicedLines('"Wait," *she whispered.* "Not yet."', 'Tom').length, 1);
        assert.equal(findVoicedLines('*I pause as Chris replies* "I know."', 'Tom').length, 1);
        assert.equal(findVoicedLines('« Reste », murmura-t-elle.', 'Tom').length, 1);
        assert.equal(findVoicedLines('Claire répond : « Demain. »', 'Tom').length, 1);
    });

    it('leaves the player\'s own lines and plain narration alone', () => {
        assert.deepEqual(findVoicedLines('"I can if I mean it," Tom says.', 'Tom'), []);
        assert.deepEqual(findVoicedLines('"Fine," I say.', 'Tom'), []);
        assert.deepEqual(findVoicedLines('*I sit back.* "You asked for unkind. There it is."', 'Tom'), []);
        assert.deepEqual(findVoicedLines('"Celestia said it. There are two options."', 'Tom'), []);
        assert.deepEqual(findVoicedLines("I eat because she asked for it, and it's good.", 'Tom'), []);
        assert.deepEqual(findVoicedLines('Doc said I needed proteins.', 'Tom'), []);
    });

    it('tells the narrator, only when there is something to tell', () => {
        const base = { settings: DEFAULT_SETTINGS, snapshot: null, fronts: null, cast: [], bench: [], retrievedBeats: [], userName: 'Tom', chatLang: 'en' };
        const voiced = renderGmContext({ ...base, latestUserMessage: "'Come home with me,' she says." });
        assert.ok(voiced.includes('has ALREADY been said'));
        assert.ok(voiced.includes("'Come home with me,' she says"));
        assert.ok(!renderGmContext({ ...base, latestUserMessage: '"Come home with me," I say.' }).includes('ALREADY been said'));
        const fr = renderGmContext({ ...base, chatLang: 'fr', latestUserMessage: '« Reste », dit-elle.' });
        assert.ok(fr.includes('ont DÉJÀ été dites'));
    });
});
