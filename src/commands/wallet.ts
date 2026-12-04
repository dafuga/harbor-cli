/*
 * Key generation and wallet command layout adapted from greymass/antelope-cli.
 * Copyright (c) Greymass Inc. and antelope-cli contributors.
 * BSD-3-Clause. See NOTICE.
 */
import {Command, Option} from 'commander'
import {deriveCustody} from '../lib/custody-derive.js'
import {readKeyPassword, readPrivateKeyInput} from '../lib/key-prompt.js'
import {changeWalletKeyPassword, createWalletKey, importWalletKey, listWalletKeys} from '../lib/wallet.js'
import type {KeyType} from '../lib/keystore.js'

function addList(command: Command): void {
  command
    .description('List public keys and their storage types')
    .option('--json', 'print JSON')
    .action(async (options: {json?: boolean}) => {
      const keys = await listWalletKeys()
      if (options.json) console.log(JSON.stringify(keys, null, 2))
      else console.table(keys)
    })
}

function addCreate(command: Command): void {
  command
    .description('Generate a key in the Secure Enclave or encrypted keystore')
    .addOption(new Option('--type <type>', 'key type').choices(['R1', 'K1', 'ed25519']).default('R1'))
    .addOption(new Option('--storage <backend>', 'override automatic storage selection').choices(['enclave', 'encrypted']))
    .option('--json', 'print public key metadata as JSON')
    .action(async (name = 'default', options: {type: KeyType; storage?: 'enclave' | 'encrypted'; json?: boolean}) => {
      const key = await createWalletKey(name, options.type, options.storage)
      console.log(options.json ? JSON.stringify(key, null, 2) : key.publicKey)
    })
}

function addImport(command: Command): void {
  command
    .description('Import a key from a hidden terminal prompt into the encrypted keystore')
    .option('--solana', 'read a Solana JSON seed or keypair')
    .option('--json', 'print public key metadata as JSON')
    .action(async (name: string, options: {solana?: boolean; json?: boolean}) => {
      const input = await readPrivateKeyInput()
      try {
        const key = await importWalletKey(name, input, Boolean(options.solana))
        console.log(options.json ? JSON.stringify(key, null, 2) : key.publicKey)
      } finally {
        input.fill(0)
      }
    })
}

export function createKeysCommand(): Command {
  const keys = new Command('keys').description('Manage secure signing keys')
  addList(keys.command('list'))
  addCreate(keys.command('create [name]'))
  addImport(keys.command('import <name>'))
  keys.command('derive-custody')
    .description('Derive the HRBR custody keys from hrbr-one, hrbr-two and hrbr-three (HRBR custody seed v1)')
    .option('--out <file>', 'public-key worksheet to write', 'hrbr-custody-public-keys.tsv')
    .option('--public-only', 'derive and write public keys only; create no keystore entries')
    .option('--compare <file>', 'require the derived public keys to match this worksheet (implies --public-only)')
    .option('--sources <names>', 'the three source keys, in order', 'hrbr-one,hrbr-two,hrbr-three')
    .option('--expect <public-keys>', 'comma-separated source PUBLIC keys, in order; refuse if any differs')
    .action(async (options: {out: string; publicOnly?: boolean; compare?: string; sources: string; expect?: string}) => {
      if (process.env.HARBOR_KEY_PASSWORD_FD !== undefined) {
        throw new Error('derive-custody asks for several passwords; run it in an interactive terminal')
      }
      const store = !options.publicOnly && !options.compare
      const result = await deriveCustody({
        sources: options.sources.split(',').map((name) => name.trim()),
        out: options.out, store, compare: options.compare,
        expect: options.expect?.split(',').map((key) => key.trim()),
        password: (label, confirm) => readKeyPassword(label, confirm),
      })
      console.log(`Wrote ${options.out}: ${result.publicKeys} PUBLIC keys, sha256 ${result.sha256}`)
      if (store) console.log(`Created ${result.stored.length} encrypted keystore entries (hrbr-custody-*).`)
      console.log('No seed, mnemonic or private key was printed or written outside the encrypted keystore.')
    })
  keys.command('passwd <name>')
    .description('Change the password for an encrypted signing key')
    .action(async (name: string) => {
      await changeWalletKeyPassword(name)
      console.log('Key password changed.')
    })
  return keys
}

export function createWalletCommand(): Command {
  const wallet = new Command('wallet').description('Manage Harbor CLI signing keys')
  addList(wallet.command('keys'))
  const create = wallet.command('keys:create [name]')
  addCreate(create)
  create.setOptionValue('type', 'K1')
  addImport(wallet.command('keys:add <name>').alias('import'))
  return wallet
}
