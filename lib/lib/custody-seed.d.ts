export declare const CUSTODY_SOURCES: readonly ["hrbr-one", "hrbr-two", "hrbr-three"];
export declare const CUSTODY_HKDF_SALT = "HRBR custody seed v1";
export declare const CUSTODY_HKDF_INFO = "bip39-entropy";
export declare const CUSTODY_PATH_PREFIX = "m/44'/194'/0'/0/";
export declare const CUSTODY_TEST_INDEX = 99;
export declare const CUSTODY_OWNER_BASE = 100;
export declare const CUSTODY_TEST_ACCOUNT = "hrbrcusttest";
export type CustodyRole = 'owner' | 'active' | 'test';
export type CustodyRow = {
    slot: string;
    account: string;
    role: CustodyRole;
    index: number;
    path: string;
    keyName: string;
};
/** The 41 key slots, in worksheet order: per account owner then active, then the test key. */
export declare function custodyScheme(): CustodyRow[];
/** HKDF-SHA256 over the three 32-byte scalars, in order. */
export declare function custodyEntropy(secrets: Buffer[], salt?: string, info?: string): Buffer;
/** BIP39 mnemonic as UTF-8 bytes (words joined by single spaces). Caller must wipe it. */
export declare function mnemonicBytes(entropy: Buffer): Buffer;
/** BIP39 seed (English words are already NFKD). */
export declare function bip39Seed(mnemonic: Buffer, passphrase?: string): Buffer;
type Node = {
    key: Buffer;
    chain: Buffer;
};
export declare function bip32Master(seed: Buffer): Node;
export declare function bip32Child(parent: Node, index: number): Node;
export declare function parsePath(path: string): number[];
/** Private key at `path` (32 bytes). Caller must wipe it. */
export declare function derivePath(seed: Buffer, path: string): Buffer;
export type DerivedCustodyKey = CustodyRow & {
    publicKey: string;
    secret: Buffer;
};
/**
 * Derive every custody key from the three source scalars. The returned secrets must be wiped by
 * the caller (wipeDerived). The entropy, mnemonic and seed never leave this function.
 */
export declare function deriveCustodyKeys(secrets: Buffer[], salt?: string, info?: string): DerivedCustodyKey[];
export declare function wipeDerived(keys: DerivedCustodyKey[]): void;
/** Public worksheet in the format `custody.py keys --worksheet` checks. Public keys only. */
export declare function custodyWorksheet(keys: Pick<DerivedCustodyKey, keyof CustodyRow | 'publicKey'>[], sources: string[]): string;
export {};
