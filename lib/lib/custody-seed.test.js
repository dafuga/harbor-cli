import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { bip32Master, bip39Seed, custodyEntropy, custodyScheme, custodyWorksheet, deriveCustodyKeys, derivePath, mnemonicBytes, wipeDerived, } from './custody-seed.js';
// Throwaway vectors generated with @noble/hashes, @scure/bip39 and @scure/bip32 (independent reference code).
// The same file is checked by the Python implementation in dafuga/harbor tools/hrbr/custody.
const V = JSON.parse(readFileSync(fileURLToPath(new URL('../../src/lib/custody-seed.vectors.json', import.meta.url)), 'utf8'));
const sources = () => V.sources_hex.map((h) => Buffer.from(h, 'hex'));
test('standard BIP39 and BIP32 vectors', () => {
    const zero = mnemonicBytes(Buffer.alloc(32));
    assert.equal(zero.toString(), V.standard.bip39_zero_entropy_32.mnemonic);
    assert.equal(bip39Seed(zero, 'TREZOR').toString('hex'), V.standard.bip39_zero_entropy_32.seed_trezor);
    const seed = Buffer.from(V.standard.bip32_vector1.seed, 'hex');
    assert.equal(bip32Master(seed).key.toString('hex'), V.standard.bip32_vector1.master_private);
    for (const path of ["m/0'/1/2'", "m/0'/1/2'/2/1000000000"]) {
        assert.equal(derivePath(seed, path).toString('hex'), V.standard.bip32_vector1[path]);
    }
});
test('custody seed v1 matches the reference vectors for all 41 keys', () => {
    const entropy = custodyEntropy(sources());
    assert.equal(entropy.toString('hex'), V.expected.entropy);
    const mnemonic = mnemonicBytes(entropy);
    assert.equal(mnemonic.toString(), V.expected.mnemonic);
    assert.equal(bip39Seed(mnemonic).toString('hex'), V.expected.seed);
    const keys = deriveCustodyKeys(sources());
    try {
        assert.equal(keys.length, 41);
        assert.deepEqual(keys.map(({ account, role, index, publicKey }) => ({ account, role, index, public_key: publicKey })), V.expected.keys);
        assert.equal(keys[40].secret.toString('hex'), V.expected.test_private_key_hex);
        assert.equal(new Set(keys.map((k) => k.publicKey)).size, 41);
    }
    finally {
        wipeDerived(keys);
    }
});
test('source order and salt are part of the seed', () => {
    const [a, b, c] = sources();
    assert.equal(custodyEntropy([b, a, c]).toString('hex'), V.order_changed_first_two.entropy);
    assert.notEqual(V.order_changed_first_two.entropy, V.expected.entropy);
    assert.equal(custodyEntropy([a, b, c], 'HRBR custody seed v2').toString('hex'), V.salt_v2.entropy);
    const swapped = deriveCustodyKeys([b, a, c]);
    try {
        assert.equal(swapped[1].publicKey, V.order_changed_first_two.A1_active);
        assert.notEqual(swapped[1].publicKey, V.expected.keys[1].public_key);
    }
    finally {
        wipeDerived(swapped);
    }
});
test('inputs must be three distinct 32-byte keys', () => {
    const [a, b] = sources();
    assert.throws(() => custodyEntropy([a, b]), /exactly three/);
    assert.throws(() => custodyEntropy([a, b, Buffer.alloc(31)]), /exactly three/);
    assert.throws(() => custodyEntropy([a, b, a]), /three different keys/);
});
test('scheme: active n, owner 100+n, test 99, unique key names', () => {
    const rows = custodyScheme();
    assert.equal(rows.length, 41);
    assert.deepEqual(rows[0], { slot: 'A1', account: 'hrbrcusta1', role: 'owner', index: 101,
        path: "m/44'/194'/0'/0/101", keyName: 'hrbr-custody-a1-owner' });
    assert.deepEqual(rows[39], { slot: 'D5', account: 'hrbrcustd5', role: 'active', index: 20,
        path: "m/44'/194'/0'/0/20", keyName: 'hrbr-custody-d5-active' });
    assert.equal(rows[40].index, 99);
    assert.equal(new Set(rows.map((r) => r.keyName)).size, 41);
    assert.equal(new Set(rows.map((r) => r.index)).size, 41);
});
test('worksheet carries public keys only', () => {
    const keys = deriveCustodyKeys(sources());
    try {
        const sheet = custodyWorksheet(keys, ['hrbr-one', 'hrbr-two', 'hrbr-three']);
        assert.match(sheet, /^# scheme active_base=0 owner_base=100 test_index=99$/m);
        assert.equal(sheet.trim().split('\n').length, 4 + 41);
        for (const k of keys) {
            assert(!sheet.includes(k.secret.toString('hex')));
            assert(sheet.includes(`${k.slot}\t${k.account}\t${k.role}\t${k.index}\t44'/194'/0'/0/${k.index}\t${k.publicKey}`));
        }
        assert(!sheet.includes(V.expected.mnemonic.split(' ').slice(0, 3).join(' ')));
    }
    finally {
        wipeDerived(keys);
    }
});
