import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './_load-ts.mjs';

const { chunkTranscriptRows, parseCatchupChunkJson } = await loadTs('src/server/catchup.ts');

function makeItems(count, textLen = 300) {
    const items = [];
    for (let i = 0; i < count; i++) {
        const isAssistant = i % 2 === 1;
        items.push({
            id: 100 + i,
            seq: i,
            isAssistant,
            digest: `dig_${i}`,
            speaker: isAssistant ? 'Clara' : 'Tom',
            text: `Turn ${i}: ${'x'.repeat(textLen)}`,
        });
    }
    return items;
}

describe('Full chat catch-up (`src/server/catchup.ts`)', () => {
    it('returns no historical chunks for short chats already covered by Scribe + Showrunner', () => {
        const chunks = chunkTranscriptRows(makeItems(12, 200));
        assert.equal(chunks.length, 0);
    });

    it('splits long chats into bounded chunks anchored to each chunk final assistant message and keeps earliest + newest when capped', () => {
        const items = makeItems(60, 500);
        const chunks = chunkTranscriptRows(items, {
            maxChunkChars: 3_000,
            maxMsgChars: 400,
            maxChunks: 4,
            keepTail: 10,
        });

        assert.equal(chunks.length, 4);
        // Earliest chunk starts at seq 0 (origin)
        assert.equal(chunks[0].startSeq, 0);
        // Last historical chunk ends before the kept 10-message tail (seq 49)
        assert.equal(chunks[chunks.length - 1].endSeq, 49);
        for (const ch of chunks) {
            assert.ok(ch.anchorSeq >= ch.startSeq && ch.anchorSeq <= ch.endSeq);
            assert.equal(ch.anchorSeq % 2, 1, 'Anchor must be a completed assistant turn');
            assert.ok(ch.transcript.includes('Clara:'));
        }
    });

    it('parses chunk JSON cleanly, strips <think>/fences, repairs mild truncation, and caps key_facts at 3', () => {
        const raw = [
            '<think>Summarizing chapter 1...</think>',
            '```json',
            '{',
            '  "scene_summary": "Tom and Clara met in the dorm kitchen on Christmas Eve and shared tea.",',
            '  "key_facts": [',
            '    {"summary": "Clara was excluded from her family Christmas.", "entities": ["Clara"]},',
            '    {"summary": "Tom bought plush earmuffs for Clara.", "entities": ["Tom", "Clara"]},',
            '    {"summary": "It is snowing heavily outside.", "entities": []},',
            '    {"summary": "Extra fourth fact should be dropped.", "entities": []}',
            '  ],',
            '  "actors": ["Tom", "Clara", "clara"]',
            '}',
            '```',
        ].join('\n');

        const parsed = parseCatchupChunkJson(raw);
        assert.ok(parsed);
        assert.ok(parsed.scene_summary.includes('dorm kitchen'));
        assert.equal(parsed.key_facts.length, 3);
        assert.deepEqual(parsed.actors, ['Tom', 'Clara']);

        // Truncated output repair
        const truncated = '{"scene_summary": "They talked by the window.", "key_facts": [{"summary": "Clara revealed her secret."';
        const repaired = parseCatchupChunkJson(truncated);
        assert.ok(repaired);
        assert.equal(repaired.scene_summary, 'They talked by the window.');
        assert.equal(repaired.key_facts.length, 1);
    });
});
