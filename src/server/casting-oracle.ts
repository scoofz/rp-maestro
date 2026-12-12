import type { Database } from 'sigma-extensions';
import { CAST_BENCH_SIZE, TABLES } from '../shared/constants.ts';
import type { ChatLang } from '../shared/lang.ts';
import {
    NAME_POOLS,
    SLOP_BANNED_NAMES,
    getAgeHints,
    getQuirkSeeds,
    getRolesForCulture,
    getVoiceTicSeeds,
} from '../shared/name-pools.ts';
import type { CastNpcRow, CulturePoolId, NpcSeed } from '../shared/types.ts';

export function normalizeForMatch(text: string): string {
    return text
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

export function levenshtein(a: string, b: string): number {
    if (a === b) return 0;
    if (!a.length) return b.length;
    if (!b.length) return a.length;

    const prev = new Array<number>(b.length + 1);
    const curr = new Array<number>(b.length + 1);

    for (let j = 0; j <= b.length; j++) prev[j] = j;

    for (let i = 1; i <= a.length; i++) {
        curr[0] = i;
        const ca = a.charCodeAt(i - 1);
        for (let j = 1; j <= b.length; j++) {
            const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
            curr[j] = Math.min(
                curr[j - 1] + 1,
                prev[j] + 1,
                prev[j - 1] + cost,
            );
        }
        for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
    }

    return prev[b.length];
}

function consonantSkeleton(token: string): string {
    return token.replace(/[aeiouyh]/g, '').replace(/(.)\1+/g, '$1');
}

function splitNameTokens(fullName: string): string[] {
    return normalizeForMatch(fullName)
        .split(/[\s-]+/)
        .filter((t) => t.length >= 2);
}

/**
 * Checks whether a candidate NPC name contains any AI-slop banned token
 * or collides phonetically / via Levenshtein distance (<= 2) with any existing name.
 */
export function isPhoneticCollision(
    candidateFullName: string,
    existingFullNames: readonly string[],
): boolean {
    const candTokens = splitNameTokens(candidateFullName);
    if (!candTokens.length) return true;

    for (const token of candTokens) {
        if (SLOP_BANNED_NAMES.has(token)) return true;
    }

    const candFull = normalizeForMatch(candidateFullName);

    for (const existing of existingFullNames) {
        const exFull = normalizeForMatch(existing);
        if (!exFull) continue;
        if (candFull === exFull) return true;

        const exTokens = splitNameTokens(existing);
        for (const ct of candTokens) {
            const ctSkel = consonantSkeleton(ct);
            for (const et of exTokens) {
                if (ct === et) return true;
                const minLen = Math.min(ct.length, et.length);
                const maxDist = minLen >= 5 ? 2 : minLen >= 4 ? 1 : 0;
                if (maxDist > 0 && levenshtein(ct, et) <= maxDist) {
                    return true;
                }
                if (ctSkel.length >= 3 && ctSkel === consonantSkeleton(et)) {
                    return true;
                }
            }
        }
    }

    return false;
}

function pick<T>(arr: readonly T[], rng: () => number): T {
    return arr[Math.floor(rng() * arr.length) % arr.length];
}

function makeNpcId(name: string, rng: () => number): string {
    const slug = normalizeForMatch(name).replace(/\s+/g, '_').slice(0, 24) || 'npc';
    const suffix = Math.floor(rng() * 0xffffff)
        .toString(16)
        .padStart(6, '0');
    return `${slug}_${suffix}`;
}

export function generateNpcSeed(
    culture: CulturePoolId,
    existingNames: readonly string[],
    langOrRng: ChatLang | (() => number) = 'en',
    maybeRng?: () => number,
): { npc_id: string; name: string; seed: NpcSeed } {
    const lang: ChatLang = typeof langOrRng === 'string' ? langOrRng : 'en';
    const rng: () => number =
        typeof langOrRng === 'function' ? langOrRng : maybeRng ?? Math.random;

    const pool = NAME_POOLS[culture] ?? NAME_POOLS.fr_modern;
    const roles = getRolesForCulture(culture, lang);

    let chosenName = '';
    for (let attempt = 0; attempt < 80; attempt++) {
        const first = pick(pool.firstNames, rng);
        const last = pick(pool.surnames, rng);
        const full = `${first} ${last}`;
        if (!isPhoneticCollision(full, existingNames)) {
            chosenName = full;
            break;
        }
    }

    // Fallback scan across all pairs if random sampling hits dense cast
    if (!chosenName) {
        outer: for (const first of pool.firstNames) {
            for (const last of pool.surnames) {
                const full = `${first} ${last}`;
                if (!isPhoneticCollision(full, existingNames)) {
                    chosenName = full;
                    break outer;
                }
            }
        }
    }

    if (!chosenName) {
        chosenName = `${pick(pool.firstNames, rng)} ${pick(pool.surnames, rng)}`;
    }

    const seed: NpcSeed = {
        age_hint: pick(getAgeHints(lang), rng),
        role_hint: pick(roles, rng),
        quirk: pick(getQuirkSeeds(lang), rng),
        voice_tic: pick(getVoiceTicSeeds(lang), rng),
    };

    return {
        npc_id: makeNpcId(chosenName, rng),
        name: chosenName,
        seed,
    };
}

function parseCastRow(raw: Record<string, any>): CastNpcRow {
    let seed: NpcSeed;
    try {
        seed = JSON.parse(raw.seed_json);
    } catch {
        seed = { age_hint: '', role_hint: '', quirk: '', voice_tic: '' };
    }
    return {
        chat_id: String(raw.chat_id),
        npc_id: String(raw.npc_id),
        name: String(raw.name),
        status: raw.status === 'active' || raw.status === 'retired' ? raw.status : 'bench',
        culture: (raw.culture in NAME_POOLS ? raw.culture : 'fr_modern') as CulturePoolId,
        seed,
        agenda: raw.agenda ?? null,
        surface_mask: raw.surface_mask ?? null,
        hidden_motive: raw.hidden_motive ?? null,
        epistemic_blindspot: raw.epistemic_blindspot ?? null,
        turns_since_spoke: Number.isFinite(Number(raw.turns_since_spoke))
            ? Number(raw.turns_since_spoke)
            : 0,
        introduced_msg_id:
            raw.introduced_msg_id !== null && raw.introduced_msg_id !== undefined
                ? Number(raw.introduced_msg_id)
                : null,
        introduced_digest: raw.introduced_digest ?? null,
    };
}

function readAllCast(db: Database, chatId: string): CastNpcRow[] {
    const rows = db
        .prepare(`SELECT * FROM ${TABLES.cast} WHERE chat_id = ? ORDER BY status ASC, name ASC`)
        .all(chatId);
    return rows.map(parseCastRow);
}

/**
 * Ensures the chat has `targetCount` (default 3) grounded, collision-free Ready Bench NPCs.
 * Supports `(db, chatId, culture, lang)` as well as `(db, chatId, culture, targetCount, rng)`.
 */
export function ensureBench(
    db: Database,
    chatId: string,
    culture: CulturePoolId,
    langOrCount: ChatLang | number = 'en',
    rngOrLang?: (() => number) | ChatLang,
): CastNpcRow[] {
    const targetCount = typeof langOrCount === 'number' ? langOrCount : CAST_BENCH_SIZE;
    const lang: ChatLang =
        typeof langOrCount === 'string'
            ? langOrCount
            : typeof rngOrLang === 'string'
              ? rngOrLang
              : 'en';
    const rng: () => number = typeof rngOrLang === 'function' ? rngOrLang : Math.random;

    const all = readAllCast(db, chatId);
    const mismatchedBench = all.filter((c) => c.status === 'bench' && c.culture !== culture);
    if (mismatchedBench.length > 0) {
        const delStmt = db.prepare(
            `DELETE FROM ${TABLES.cast} WHERE chat_id = ? AND npc_id = ? AND status = 'bench'`,
        );
        for (const stale of mismatchedBench) {
            delStmt.run(chatId, stale.npc_id);
        }
    }

    const bench = all.filter((c) => c.status === 'bench' && c.culture === culture);
    const existingNames = all.map((c) => c.name);

    const insert = db.prepare(`
        INSERT OR IGNORE INTO ${TABLES.cast} (
            chat_id, npc_id, name, status, culture, seed_json,
            agenda, surface_mask, hidden_motive, epistemic_blindspot,
            turns_since_spoke, introduced_msg_id, introduced_digest
        ) VALUES (?, ?, ?, 'bench', ?, ?, NULL, NULL, NULL, NULL, 0, NULL, NULL)
    `);

    const created: CastNpcRow[] = [];
    const needed = Math.max(0, targetCount - bench.length);
    for (let i = 0; i < needed; i++) {
        const gen = generateNpcSeed(culture, existingNames, lang, rng);
        existingNames.push(gen.name);
        insert.run(chatId, gen.npc_id, gen.name, culture, JSON.stringify(gen.seed));
        created.push({
            chat_id: chatId,
            npc_id: gen.npc_id,
            name: gen.name,
            status: 'bench',
            culture,
            seed: gen.seed,
            agenda: null,
            surface_mask: null,
            hidden_motive: null,
            epistemic_blindspot: null,
            turns_since_spoke: 0,
            introduced_msg_id: null,
            introduced_digest: null,
        });
    }

    return [...bench, ...created];
}

/**
 * Replaces the current Ready Bench with fresh, non-colliding seeds matching `lang`
 * (avoiding both active/retired cast and the previously displayed bench names).
 */
export function rerollBench(
    db: Database,
    chatId: string,
    culture: CulturePoolId,
    langOrCount: ChatLang | number = 'en',
    rngOrLang?: (() => number) | ChatLang,
): CastNpcRow[] {
    const targetCount = typeof langOrCount === 'number' ? langOrCount : CAST_BENCH_SIZE;
    const lang: ChatLang =
        typeof langOrCount === 'string'
            ? langOrCount
            : typeof rngOrLang === 'string'
              ? rngOrLang
              : 'en';
    const rng: () => number = typeof rngOrLang === 'function' ? rngOrLang : Math.random;

    const all = readAllCast(db, chatId);
    const avoidNames = all.map((c) => c.name);

    const tx = db.transaction(() => {
        db.prepare(`DELETE FROM ${TABLES.cast} WHERE chat_id = ? AND status = 'bench'`).run(chatId);
        const insert = db.prepare(`
            INSERT OR IGNORE INTO ${TABLES.cast} (
                chat_id, npc_id, name, status, culture, seed_json,
                agenda, surface_mask, hidden_motive, epistemic_blindspot,
                turns_since_spoke, introduced_msg_id, introduced_digest
            ) VALUES (?, ?, ?, 'bench', ?, ?, NULL, NULL, NULL, NULL, 0, NULL, NULL)
        `);
        const fresh: CastNpcRow[] = [];
        for (let i = 0; i < targetCount; i++) {
            const gen = generateNpcSeed(culture, avoidNames, lang, rng);
            avoidNames.push(gen.name);
            insert.run(chatId, gen.npc_id, gen.name, culture, JSON.stringify(gen.seed));
            fresh.push({
                chat_id: chatId,
                npc_id: gen.npc_id,
                name: gen.name,
                status: 'bench',
                culture,
                seed: gen.seed,
                agenda: null,
                surface_mask: null,
                hidden_motive: null,
                epistemic_blindspot: null,
                turns_since_spoke: 0,
                introduced_msg_id: null,
                introduced_digest: null,
            });
        }
        return fresh;
    });

    return tx();
}

/**
 * Promotes a matching Ready Bench NPC into the active cast registry using immutable `msgId`.
 */
export function promoteBenchNpc(
    db: Database,
    chatId: string,
    name: string,
    msgId: number,
    digest: string,
): boolean {
    const targetNorm = normalizeForMatch(name);
    if (!targetNorm) return false;

    const bench = readAllCast(db, chatId).filter((c) => c.status === 'bench');
    const match = bench.find((c) => {
        const fullNorm = normalizeForMatch(c.name);
        if (fullNorm === targetNorm) return true;
        const first = fullNorm.split(' ')[0];
        return first.length >= 3 && (first === targetNorm || targetNorm.startsWith(`${first} `));
    });

    if (!match) return false;

    const result = db
        .prepare(`
            UPDATE ${TABLES.cast}
            SET status = 'active',
                introduced_msg_id = ?,
                introduced_digest = ?,
                turns_since_spoke = 0
            WHERE chat_id = ? AND npc_id = ? AND status = 'bench'
        `)
        .run(msgId, digest, chatId, match.npc_id);

    return result.changes > 0;
}
