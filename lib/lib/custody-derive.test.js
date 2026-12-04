import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { antelopePublicKey } from './antelope-key.js';
import { deriveCustody, deriveTargets } from './custody-derive.js';
import { encryptKey, listStoredKeys, readStoredKey, storeKey } from './keystore.js';
import { decryptVerifiedKey } from './wallet.js';
const V = JSON.parse(readFileSync(fileURLToPath(new URL('../../src/lib/custody-seed.vectors.json', import.meta.url)), 'utf8'));
const NAMES = ['hrbr-one', 'hrbr-two', 'hrbr-three'];
const PASSWORDS = { 'hrbr-one': 'pw one', 'hrbr-two': 'pw two', 'hrbr-three': 'pw three',
    'the 41 new custody keystores': 'custody pw' };
async function home(withSources = NAMES) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'harbor-custody-test-'));
    const previous = process.env.HARBOR_HOME;
    process.env.HARBOR_HOME = dir;
    for (const [i, name] of NAMES.entries()) {
        if (!withSources.includes(name))
            continue;
        const secret = Buffer.from(V.sources_hex[i], 'hex');
        const publicKey = antelopePublicKey('K1', secret).toString();
        await storeKey(await encryptKey({ name, type: 'K1', publicKey }, secret, Buffer.from(PASSWORDS[name])));
    }
    return { dir, restore: async () => {
            if (previous === undefined)
                delete process.env.HARBOR_HOME;
            else
                process.env.HARBOR_HOME = previous;
            await fs.rm(dir, { recursive: true, force: true });
        } };
}
function passwords(asked, override = {}) {
    return async (label, confirm) => {
        asked.push(label + (confirm ? ' (confirm)' : ''));
        return Buffer.from(override[label] ?? PASSWORDS[label]);
    };
}
function secretsIn(text) {
    const words = V.expected.mnemonic.split(' ');
    return [...V.sources_hex, V.expected.entropy, V.expected.seed, V.expected.test_private_key_hex,
        words.slice(0, 4).join(' ')].filter((s) => text.includes(s));
}
test('derive-custody stores 41 encrypted keys and writes only public keys', async () => {
    const { dir, restore } = await home();
    try {
        const out = path.join(dir, 'public.tsv');
        const asked = [];
        const logs = [];
        const result = await deriveCustody({ out, store: true, password: passwords(asked), log: (l) => logs.push(l) });
        assert.deepEqual(asked, ['hrbr-one', 'hrbr-two', 'hrbr-three', 'the 41 new custody keystores (confirm)']);
        assert.equal(result.stored.length, 41);
        const sheet = await fs.readFile(out, 'utf8');
        const rows = sheet.split('\n').filter((l) => l && !l.startsWith('#')).slice(1).map((l) => l.split('\t'));
        assert.deepEqual(rows.map(([, account, role, index, , key]) => ({ account, role, index: Number(index), public_key: key })), V.expected.keys);
        const stored = (await listStoredKeys()).filter((k) => k.name.startsWith('hrbr-custody-'));
        assert.deepEqual(stored.map((k) => k.name).sort(), deriveTargets().sort());
        const testKey = await readStoredKey('hrbr-custody-test');
        assert(testKey?.storage === 'encrypted');
        const secret = await decryptVerifiedKey(testKey, Buffer.from('custody pw'));
        assert.equal(secret.toString('hex'), V.expected.test_private_key_hex);
        secret.fill(0);
        await assert.rejects(decryptVerifiedKey(testKey, Buffer.from('pw one')), /incorrect password/);
        assert.deepEqual(secretsIn(sheet + logs.join('\n') + JSON.stringify(result)), []);
        for (const file of await fs.readdir(path.join(dir, 'keys'))) {
            assert.deepEqual(secretsIn(await fs.readFile(path.join(dir, 'keys', file), 'utf8')), []);
        }
        // Regeneration check: public-only compare against the first worksheet, no keystores written.
        const again = path.join(dir, 'again.tsv');
        const before = (await fs.readdir(path.join(dir, 'keys'))).length;
        const logs2 = [];
        await deriveCustody({ out: again, store: false, compare: out, password: passwords([]), log: (l) => logs2.push(l) });
        assert.match(logs2.join('\n'), /match .* exactly/);
        assert.equal((await fs.readdir(path.join(dir, 'keys'))).length, before);
        const tampered = path.join(dir, 'tampered.tsv');
        await fs.writeFile(tampered, sheet.replace(V.expected.keys[5].public_key, V.expected.keys[6].public_key));
        await assert.rejects(deriveCustody({ out: path.join(dir, 'x.tsv'), store: false, compare: tampered,
            password: passwords([]), log: () => { } }), /do NOT match/);
        // A second store run refuses before asking for any password.
        const asked3 = [];
        await assert.rejects(deriveCustody({ out: path.join(dir, 'y.tsv'), store: true, password: passwords(asked3), log: () => { } }), /hrbr-custody-a1-owner already exists/);
        assert.deepEqual(asked3, []);
    }
    finally {
        await restore();
    }
});
test('wrong password stops before anything is written', async () => {
    const { dir, restore } = await home();
    try {
        const out = path.join(dir, 'public.tsv');
        await assert.rejects(deriveCustody({ out, store: true, password: passwords([], { 'hrbr-two': 'wrong' }), log: () => { } }), /incorrect password/);
        await assert.rejects(fs.access(out));
        assert.deepEqual((await listStoredKeys()).map((k) => k.name).sort(), [...NAMES].sort());
    }
    finally {
        await restore();
    }
});
test('missing source keystore stops before any password prompt', async () => {
    const { dir, restore } = await home(['hrbr-one', 'hrbr-three']);
    try {
        const asked = [];
        await assert.rejects(deriveCustody({ out: path.join(dir, 'p.tsv'), store: true, password: passwords(asked), log: () => { } }), /hrbr-two not found/);
        assert.deepEqual(asked, []);
    }
    finally {
        await restore();
    }
});
test('expected source public keys are enforced before any prompt', async () => {
    const { dir, restore } = await home();
    try {
        const pubs = NAMES.map((_, i) => antelopePublicKey('K1', Buffer.from(V.sources_hex[i], 'hex')).toString());
        const asked = [];
        await assert.rejects(deriveCustody({ out: path.join(dir, 'e.tsv'), store: false, expect: [pubs[1], pubs[0], pubs[2]],
            password: passwords(asked), log: () => { } }), /hrbr-one public key differs/);
        assert.deepEqual(asked, []);
        await deriveCustody({ out: path.join(dir, 'ok.tsv'), store: false, expect: pubs, password: passwords([]), log: () => { } });
    }
    finally {
        await restore();
    }
});
test('source order matters and duplicate sources are refused', async () => {
    const { dir, restore } = await home();
    try {
        const out = path.join(dir, 'swapped.tsv');
        await deriveCustody({ out, store: false, sources: ['hrbr-two', 'hrbr-one', 'hrbr-three'], password: passwords([]),
            log: () => { } });
        const sheet = await fs.readFile(out, 'utf8');
        assert(sheet.includes(V.order_changed_first_two.A1_active));
        assert(!sheet.includes(V.expected.keys[1].public_key));
        await assert.rejects(deriveCustody({ out: path.join(dir, 'd.tsv'), store: false,
            sources: ['hrbr-one', 'hrbr-one', 'hrbr-three'], password: passwords([]), log: () => { } }), /three different/);
    }
    finally {
        await restore();
    }
});
