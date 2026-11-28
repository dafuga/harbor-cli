// HRBR custody seed v1: derive the 20 HRBR custody accounts' keys from three existing K1 keys.
//
//   entropy  = HKDF-SHA256(ikm = k(hrbr-one) || k(hrbr-two) || k(hrbr-three),   (raw 32-byte scalars, this order)
//                          salt = "HRBR custody seed v1", info = "bip39-entropy", length = 32)
//   mnemonic = BIP39 English, 24 words, from entropy
//   seed     = BIP39 PBKDF2-HMAC-SHA512(mnemonic, "mnemonic" + "", 2048 rounds), empty passphrase
//   key(i)   = BIP32 secp256k1 m/44'/194'/0'/0/i (the Anchor and Ledger EOS path, so the same seed
//              could later be loaded on a hardware wallet)
//
// Account n (A1 = 1 ... D5 = 20): active = index n, owner = index 100 + n. Testnet signing check = index 99.
// Spec and regeneration runbook: dafuga/harbor tools/hrbr/custody/README.md. A second, independent
// implementation lives in tools/hrbr/custody/custody.py; both must match derivation-vectors.json.
import {createECDH, createHash, createHmac, hkdfSync, pbkdf2Sync} from 'node:crypto'
import {antelopePublicKey} from './antelope-key.js'
import {BIP39_ENGLISH} from './bip39-english.js'

export const CUSTODY_SOURCES = ['hrbr-one', 'hrbr-two', 'hrbr-three'] as const
export const CUSTODY_HKDF_SALT = 'HRBR custody seed v1'
export const CUSTODY_HKDF_INFO = 'bip39-entropy'
export const CUSTODY_PATH_PREFIX = "m/44'/194'/0'/0/"
export const CUSTODY_TEST_INDEX = 99
export const CUSTODY_OWNER_BASE = 100
export const CUSTODY_TEST_ACCOUNT = 'hrbrcusttest'

const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n
const HARDENED = 0x80000000

export type CustodyRole = 'owner' | 'active' | 'test'
export type CustodyRow = {slot: string; account: string; role: CustodyRole; index: number; path: string; keyName: string}

/** The 41 key slots, in worksheet order: per account owner then active, then the test key. */
export function custodyScheme(): CustodyRow[] {
  const rows: CustodyRow[] = []
  let n = 0
  for (const group of ['a', 'b', 'c', 'd']) {
    for (let i = 1; i <= 5; i++) {
      n++
      const slot = group.toUpperCase() + i
      const account = `hrbrcust${group}${i}`
      for (const [role, index] of [['owner', CUSTODY_OWNER_BASE + n], ['active', n]] as const) {
        rows.push({slot, account, role, index, path: CUSTODY_PATH_PREFIX + index,
                   keyName: `hrbr-custody-${slot.toLowerCase()}-${role}`})
      }
    }
  }
  rows.push({slot: 'TEST', account: CUSTODY_TEST_ACCOUNT, role: 'test', index: CUSTODY_TEST_INDEX,
             path: CUSTODY_PATH_PREFIX + CUSTODY_TEST_INDEX, keyName: 'hrbr-custody-test'})
  return rows
}

function scalar(bytes: Buffer): bigint {
  return BigInt('0x' + (bytes.length ? bytes.toString('hex') : '0'))
}

function scalarBytes(value: bigint): Buffer {
  return Buffer.from(value.toString(16).padStart(64, '0'), 'hex')
}

/** HKDF-SHA256 over the three 32-byte scalars, in order. */
export function custodyEntropy(secrets: Buffer[], salt = CUSTODY_HKDF_SALT, info = CUSTODY_HKDF_INFO): Buffer {
  if (secrets.length !== 3 || secrets.some((s) => s.length !== 32)) {
    throw new Error('custody seed needs exactly three 32-byte K1 keys')
  }
  if (secrets[0].equals(secrets[1]) || secrets[0].equals(secrets[2]) || secrets[1].equals(secrets[2])) {
    throw new Error('custody seed inputs must be three different keys')
  }
  const ikm = Buffer.concat(secrets)
  try {
    return Buffer.from(hkdfSync('sha256', ikm, Buffer.from(salt), Buffer.from(info), 32))
  } finally {
    ikm.fill(0)
  }
}

/** BIP39 mnemonic as UTF-8 bytes (words joined by single spaces). Caller must wipe it. */
export function mnemonicBytes(entropy: Buffer): Buffer {
  if (entropy.length < 16 || entropy.length > 32 || entropy.length % 4) throw new Error('invalid BIP39 entropy')
  const checksumBits = entropy.length / 4
  const hash = createHash('sha256').update(entropy).digest()
  const bits = (scalar(entropy) << BigInt(checksumBits)) | (BigInt(hash[0]) >> BigInt(8 - checksumBits))
  const count = (entropy.length * 8 + checksumBits) / 11
  const parts: Buffer[] = []
  for (let w = count - 1; w >= 0; w--) {
    const index = Number((bits >> BigInt(w * 11)) & 0x7ffn)
    parts.push(Buffer.from(BIP39_ENGLISH[index], 'utf8'))
    if (w) parts.push(Buffer.from(' '))
  }
  return Buffer.concat(parts)
}

/** BIP39 seed (English words are already NFKD). */
export function bip39Seed(mnemonic: Buffer, passphrase = ''): Buffer {
  return pbkdf2Sync(mnemonic, Buffer.from('mnemonic' + passphrase.normalize('NFKD'), 'utf8'), 2048, 64, 'sha512')
}

type Node = {key: Buffer; chain: Buffer}

function wipe(node: Node): void {
  node.key.fill(0)
  node.chain.fill(0)
}

function split(I: Buffer): {IL: Buffer; IR: Buffer} {
  return {IL: Buffer.from(I.subarray(0, 32)), IR: Buffer.from(I.subarray(32))}
}

export function bip32Master(seed: Buffer): Node {
  const I = createHmac('sha512', 'Bitcoin seed').update(seed).digest()
  const {IL, IR} = split(I)
  I.fill(0)
  const k = scalar(IL)
  if (k === 0n || k >= N) throw new Error('invalid BIP32 master key')
  return {key: IL, chain: IR}
}

function compressedPublic(secret: Buffer): Buffer {
  const ecdh = createECDH('secp256k1')
  ecdh.setPrivateKey(secret)
  return ecdh.getPublicKey(null, 'compressed')
}

export function bip32Child(parent: Node, index: number): Node {
  const ser = Buffer.alloc(4)
  ser.writeUInt32BE(index >>> 0)
  const data = index >= HARDENED
    ? Buffer.concat([Buffer.alloc(1), parent.key, ser])
    : Buffer.concat([compressedPublic(parent.key), ser])
  const I = createHmac('sha512', parent.chain).update(data).digest()
  data.fill(0)
  const {IL, IR} = split(I)
  I.fill(0)
  const il = scalar(IL)
  IL.fill(0)
  const child = (il + scalar(parent.key)) % N
  if (il >= N || child === 0n) {
    IR.fill(0)
    throw new Error('BIP32 derivation produced an invalid key at index ' + index)
  }
  return {key: scalarBytes(child), chain: IR}
}

export function parsePath(path: string): number[] {
  if (!/^m(\/\d+'?)*$/.test(path)) throw new Error('invalid BIP32 path')
  return path.split('/').slice(1).map((part) => {
    const value = Number(part.replace("'", ''))
    if (!Number.isSafeInteger(value) || value >= HARDENED) throw new Error('invalid BIP32 path index')
    return part.endsWith("'") ? value + HARDENED : value
  })
}

/** Private key at `path` (32 bytes). Caller must wipe it. */
export function derivePath(seed: Buffer, path: string): Buffer {
  let node = bip32Master(seed)
  for (const index of parsePath(path)) {
    const next = bip32Child(node, index)
    wipe(node)
    node = next
  }
  node.chain.fill(0)
  return node.key
}

export type DerivedCustodyKey = CustodyRow & {publicKey: string; secret: Buffer}

/**
 * Derive every custody key from the three source scalars. The returned secrets must be wiped by
 * the caller (wipeDerived). The entropy, mnemonic and seed never leave this function.
 */
export function deriveCustodyKeys(secrets: Buffer[], salt = CUSTODY_HKDF_SALT, info = CUSTODY_HKDF_INFO): DerivedCustodyKey[] {
  const entropy = custodyEntropy(secrets, salt, info)
  const mnemonic = mnemonicBytes(entropy)
  entropy.fill(0)
  const seed = bip39Seed(mnemonic)
  mnemonic.fill(0)
  // Derive the shared m/44'/194'/0'/0 parent once.
  let parent: Node | undefined
  const out: DerivedCustodyKey[] = []
  try {
    parent = bip32Master(seed)
    for (const index of parsePath(CUSTODY_PATH_PREFIX.slice(0, -1))) {
      const next = bip32Child(parent, index)
      wipe(parent)
      parent = next
    }
    for (const row of custodyScheme()) {
      const child = bip32Child(parent, row.index)
      child.chain.fill(0)
      out.push({...row, secret: child.key, publicKey: antelopePublicKey('K1', child.key).toString()})
    }
    return out
  } catch (error) {
    wipeDerived(out)
    throw error
  } finally {
    seed.fill(0)
    if (parent) wipe(parent)
  }
}

export function wipeDerived(keys: DerivedCustodyKey[]): void {
  for (const key of keys) key.secret.fill(0)
}

/** Public worksheet in the format `custody.py keys --worksheet` checks. Public keys only. */
export function custodyWorksheet(keys: Pick<DerivedCustodyKey, keyof CustodyRow | 'publicKey'>[], sources: string[]): string {
  const lines = [
    `# scheme active_base=0 owner_base=${CUSTODY_OWNER_BASE} test_index=${CUSTODY_TEST_INDEX}`,
    `# derived by: harbor keys derive-custody (${CUSTODY_HKDF_SALT}) from ${sources.join(', ')}`,
    '# public keys only',
    ['slot', 'account', 'role', 'anchor_index', 'path', 'public_key'].join('\t'),
  ]
  for (const k of keys) {
    lines.push([k.slot, k.account, k.role, String(k.index), k.path.replace(/^m\//, ''), k.publicKey].join('\t'))
  }
  return lines.join('\n') + '\n'
}
