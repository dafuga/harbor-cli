export type PasswordSource = (label: string, confirm: boolean) => Promise<Buffer>;
export type DeriveCustodyOptions = {
    sources?: string[];
    out: string;
    store: boolean;
    compare?: string;
    expect?: string[];
    password: PasswordSource;
    log?: (line: string) => void;
};
export type DeriveCustodyResult = {
    worksheet: string;
    sha256: string;
    stored: string[];
    publicKeys: number;
};
export declare function deriveCustody(options: DeriveCustodyOptions): Promise<DeriveCustodyResult>;
export declare function deriveTargets(): string[];
