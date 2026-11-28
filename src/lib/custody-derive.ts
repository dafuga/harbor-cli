// `harbor keys derive-custody`: unlock hrbr-one, hrbr-two and hrbr-three, derive the HRBR custody keys
// (custody-seed.ts), store each as an encrypted keystore entry, and write the PUBLIC worksheet.
// Nothing secret is printed, logged or written outside the encrypted keystore.
import {createHash, timingSafeEqual} from 'node:crypto'
import fs from 'node:fs/promises'
import {CUSTODY_SOURCES, custodyScheme, custodyWorksheet, deriveCustodyKeys, wipeDerived, type DerivedCustodyKey} from './custody-seed.js'
import {encryptKey, readStoredKey, storeKey, type StoredKey} from './keystore.js'
import {decryptVerifiedKey} from './wallet.js'

type Encrypted = Extract<StoredKey, {storage: 'encrypted'}>
export type PasswordSource = (label: string, confirm: boolean) => Promise<Buffer>

export type DeriveCustodyOptions = {
  sources?: string[]
  out: string
  store: boolean            // false = public keys only (regeneration check), no keystores written
  compare?: string          // existing worksheet that the derived public keys must match exactly
  expect?: string[]         // the three source PUBLIC keys, in order; refuse on any difference
  password: PasswordSource
  log?: (line: string) => void
}

export type DeriveCustodyResult = {worksheet: string; sha256: string; stored: string[]; publicKeys: number}

async function sourceRecord(name: string): Promise<Encrypted> {
  const record = await readStoredKey(name)
  if (!record) throw new Error(`keystore entry ${name} not found in the Harbor keystore (~/.harbor/keys)`)
  if (record.storage !== 'encrypted' || record.type !== 'K1') {
    throw new Error(`keystore entry ${name} must be an encrypted K1 key`)
  }
  return record
}

function rowsOf(sheet: string): string[] {
  return sheet.split('\n').filter((line) => line && !line.startsWith('#'))
}

export async function deriveCustody(options: DeriveCustodyOptions): Promise<DeriveCustodyResult> {
  const log = options.log ?? ((line: string) => process.stderr.write(line + '\n'))
  const sources = options.sources ?? [...CUSTODY_SOURCES]
  if (sources.length !== 3 || new Set(sources).size !== 3) throw new Error('give exactly three different source keys')

  // Check everything that can fail before asking for any password.
  const records = await Promise.all(sources.map(sourceRecord))
  if (options.expect) {
    if (options.expect.length !== 3) throw new Error('--expect needs the three source public keys, in order')
    records.forEach((r, i) => {
      if (r.publicKey !== options.expect![i]) throw new Error(`${r.name} public key differs from the expected key ${i + 1}`)
    })
  }
  const targets = deriveTargets()
  if (options.store) {
    for (const name of targets) {
      if (await readStoredKey(name)) throw new Error(`keystore entry ${name} already exists; nothing was changed`)
    }
  }
  const compare = options.compare ? await fs.readFile(options.compare, 'utf8') : undefined
  try {
    await fs.access(options.out)
    throw new Error(`${options.out} already exists; choose another --out`)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }

  log('Source keys (in this order):')
  records.forEach((r, i) => log(`  ${i + 1}. ${r.name}  ${r.publicKey}`))

  const secrets: Buffer[] = []
  let derived: DerivedCustodyKey[] = []
  let newPassword: Buffer | undefined
  const stored: string[] = []
  try {
    for (const record of records) {
      const password = await options.password(record.name, false)
      try {
        secrets.push(await decryptVerifiedKey(record, password))
      } finally {
        password.fill(0)
      }
    }
    derived = deriveCustodyKeys(secrets)
    for (const s of secrets) s.fill(0)

    const worksheet = custodyWorksheet(derived, sources)
    if (compare !== undefined) {
      const a = rowsOf(compare).join('\n')
      const b = rowsOf(worksheet).join('\n')
      if (a.length !== b.length || !timingSafeEqual(Buffer.from(a), Buffer.from(b))) {
        throw new Error('derived public keys do NOT match ' + options.compare)
      }
      log(`Derived public keys match ${options.compare} exactly (41 rows).`)
    }

    if (options.store) {
      newPassword = await options.password(`the ${derived.length} new custody keystores`, true)
      log(`Encrypting ${derived.length} keystore entries (about a second each)...`)
      for (const key of derived) {
        const record = await encryptKey({name: key.keyName, type: 'K1', publicKey: key.publicKey}, key.secret, newPassword)
        await storeKey(record)
        stored.push(key.keyName)
        const check = await decryptVerifiedKey(record, newPassword)
        check.fill(0)
      }
    }

    await fs.writeFile(options.out, worksheet, {flag: 'wx', mode: 0o644})
    const sha256 = createHash('sha256').update(worksheet).digest('hex')
    return {worksheet, sha256, stored, publicKeys: derived.length}
  } finally {
    for (const s of secrets) s.fill(0)
    wipeDerived(derived)
    newPassword?.fill(0)
  }
}

export function deriveTargets(): string[] {
  return custodyScheme().map((row) => row.keyName)
}
