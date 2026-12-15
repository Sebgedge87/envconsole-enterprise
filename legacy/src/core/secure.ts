/*
 * Client data at rest on your own machine. Everything the console keeps about clients (settings and
 * environments, logs, saved copies, caches, snapshots, approvals, change records) is encrypted with
 * AES-256-GCM. Each client folder has its own data key (client-key.json), locked with the machine
 * key; the machine key also encrypts the few files every client shares (the client list, the
 * dashboard key, checklist templates). Removing a client destroys its key, so its files, and any
 * copy of them, can't be read again, and one client's file can't be read as another's.
 *
 * The machine key is kept in keys.json twice: protected with Windows DPAPI (only your Windows account
 * can unlock it), and wrapped with a recovery key shown once when it's made, which unlocks the data
 * on another PC or after a Windows profile rebuild. It's unlocked once when the console starts and
 * then held in memory, so reading and writing files stays synchronous.
 *
 * Where DPAPI isn't available (Linux, macOS), the key comes from PCX_DATA_KEY (32 bytes, base64).
 * Plain files written before encryption are still read, and rewritten encrypted.
 */
import { createCipheriv, createDecipheriv, randomBytes, randomInt, scryptSync } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { runProcess, type Runner } from "./proc.js";
import { slowStep } from "./util.js";


/** What every encrypted file and log line starts with (followed by the id of the key used, then the data). */
export const ENC_PREFIX = "pcx-enc:2:";
/** Files written by the first version, all encrypted with the machine key; still read. */
const V1_PREFIX = "pcx-enc:1:";
const KEY_BYTES = 32;
const RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

/** The client data can't be read or written yet: the key isn't unlocked. */
export class DataLockedError extends Error {
  constructor(message = "Client data is locked. Start the console on Windows as the same user, or unlock it with your recovery key: pcx data unlock.") {
    super(message);
    this.name = "DataLockedError";
  }
}

/** Windows DPAPI (current user) through the built-in Windows PowerShell; no-op elsewhere. */
export interface Protector {
  kind: "dpapi" | "none";
  protect(s: string): Promise<string>;
  unprotect(s: string): Promise<string>;
}
/** How secrets are protected on this machine: Windows' DPAPI (encrypted with your Windows account) on Windows; not encrypted elsewhere. */
export function defaultProtector(run: Runner = runProcess): Protector {
  if (process.platform !== "win32") return { kind: "none", protect: async (s) => s, unprotect: async (s) => s };
  const ps = (script: string, data: string) =>
    run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Add-Type -AssemblyName System.Security; ${script}`], { env: { ...process.env, PCX_DATA: data }, timeoutMs: 20_000 }).then((r) => {
      if (r.code !== 0) throw new Error(r.stderr || "Windows data protection failed");
      return r.stdout.trim();
    });
  return {
    kind: "dpapi",
    protect: (s) => ps("[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($env:PCX_DATA), $null, 'CurrentUser'))", s),
    unprotect: (s) => ps("[Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($env:PCX_DATA), $null, 'CurrentUser'))", s)
  };
}

// ------------------------------------------------------------------ folders

/** The current client's data folder: PCX_HOME, or ~/.pcx. */
export const dataHome = () => process.env.PCX_HOME || join(homedir(), ".pcx");
/** The folder that holds every client and keys.json: PCX_ROOT, else PCX_HOME, else ~/.pcx. */
export const dataRoot = () => process.env.PCX_ROOT || process.env.PCX_HOME || join(homedir(), ".pcx");
/** Where the protected data key is kept. */
export const keysFile = (root = dataRoot()) => join(root, "keys.json");
/** Notes when files already on the machine were encrypted, so it's done once (whichever way the key is kept). */
const migratedFile = (root: string) => join(root, "encrypted.txt");
/** Whether encryption is on for this machine folder: a small plain file, since settings themselves are encrypted. */
const settingFile = (root: string) => join(root, "encryption.json");

/** Whether client data is encrypted on this machine (on unless it's been turned off). */
export function encryptionEnabled(root = dataRoot()): boolean {
  try {
    return (JSON.parse(readFileSync(settingFile(root), "utf8")) as { enabled?: boolean }).enabled !== false;
  } catch {
    return true;
  }
}

function writeSetting(root: string, enabled: boolean): void {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  writeFileSync(settingFile(root), JSON.stringify({ enabled, changed: new Date().toISOString() }, null, 2), { mode: 0o600 });
}

// ------------------------------------------------------------------ the key

interface KeyFile {
  v: 1;
  created: string;
  /** The data key protected with DPAPI (base64), when made on Windows. */
  dpapi?: string;
  /** The data key wrapped with the recovery key. */
  recovery: { salt: string; wrapped: string };
  /** The recovery key, encrypted with the data key, so it can be shown again to the same Windows user. */
  recoveryCode: string;
  /** When the recovery key was confirmed as saved. */
  recoverySaved?: string;
}

let dataKey: Buffer | undefined;
/** How the dashboard hands its unlocked key to the pcx commands its terminal runs (so each doesn't unlock it again). */
const CHILD_KEY_VAR = "PCX_DATA_KEY_RUN";

/** Environment variables for a pcx command started by this process, carrying the unlocked key. */
export function childKeyEnv(): Record<string, string> {
  const key = dataKey;
  return key ? { [CHILD_KEY_VAR]: key.toString("base64") } : {};
}
let required = false;
/** Encryption is turned off: files are written as they are (encrypted ones are still read while the key is available). */
let writePlain = false;

function envKey(): Buffer | undefined {
  const v = (process.env.PCX_DATA_KEY || process.env[CHILD_KEY_VAR])?.trim();
  if (!v) return undefined;
  const k = Buffer.from(v, "base64");
  if (k.length !== KEY_BYTES) throw new DataLockedError("PCX_DATA_KEY must be 32 bytes, base64-encoded (for example the output of: openssl rand -base64 32).");
  return k;
}

/** The unlocked data key, if any: the one unlocked at start, else PCX_DATA_KEY. */
function currentKey(): Buffer | undefined {
  return dataKey ?? envKey();
}

/** True when client data can be encrypted and read. */
export const dataKeyReady = () => currentKey() !== undefined;

/** Forget the unlocked key (sign-out of the process, tests). */
export function lockData(): void {
  dataKey = undefined;
  clientKeys.clear();
  required = false;
  writePlain = false;
}

function seal(key: Buffer, plain: Buffer, aad: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad, "utf8"));
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64url");
}

function open(key: Buffer, sealed: string, aad: string): Buffer {
  const raw = Buffer.from(sealed, "base64url");
  if (raw.length < 28) throw new Error("too short");
  const d = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
  d.setAAD(Buffer.from(aad, "utf8"));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]);
}

/** A new recovery key: 25 letters and digits in groups of five (no 0/O or 1/I). */
function newRecoveryCode(): string {
  const chars = Array.from({ length: 25 }, () => RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)]);
  return [0, 5, 10, 15, 20].map((i) => chars.slice(i, i + 5).join("")).join("-");
}

const normaliseCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");
const recoveryWrapKey = (code: string, salt: Buffer) => scryptSync(normaliseCode(code), salt, KEY_BYTES, SCRYPT);

function readKeyFile(root: string): KeyFile | undefined {
  const f = keysFile(root);
  if (!existsSync(f)) return undefined;
  return JSON.parse(readFileSync(f, "utf8")) as KeyFile;
}

function writeKeyFile(root: string, k: KeyFile): void {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const f = keysFile(root);
  const tmp = `${f}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, JSON.stringify(k, null, 2), { mode: 0o600 });
  renameSync(tmp, f);
}

/** The result of unlocking at start. */
export interface UnlockResult {
  /** ready: unlocked; created: a new key was made (show recoveryKey once); needs-recovery: DPAPI couldn't unlock it here; unavailable: no DPAPI and no PCX_DATA_KEY; off: encryption is turned off. */
  state: "ready" | "created" | "needs-recovery" | "unavailable" | "off";
  /** The recovery key, when a new key was just made. */
  recoveryKey?: string;
  /** Whether the recovery key has been confirmed as saved. */
  recoverySaved: boolean;
  message?: string;
}

/**
 * Unlocks the data key for this run (call once at start, before reading settings). Makes a new key
 * on first use on Windows. After this, files written through this module are always encrypted:
 * with no key, writing client data fails rather than writing it in plain text. When encryption is
 * turned off (setEncryption), files are written as they are, and the key is only used to read any
 * still encrypted.
 */
export async function unlockData(opts: { protector?: Protector; root?: string } = {}): Promise<UnlockResult> {
  const root = opts.root ?? dataRoot();
  const protector = opts.protector ?? defaultProtector();
  if (!encryptionEnabled(root)) {
    writePlain = true;
    required = false;
    if (envKey() || existsSync(keysFile(root))) await loadKey(root, protector, false);
    return { state: "off", recoverySaved: true };
  }
  writePlain = false;
  required = true;
  return loadKey(root, protector, true);
}

/** Gets the key from PCX_DATA_KEY or keys.json (unlocking it with DPAPI), making one when allowed and there's none. */
async function loadKey(root: string, protector: Protector, create: boolean): Promise<UnlockResult> {
  const fromEnv = envKey();
  const saved = readKeyFile(root);
  // Already unlocked in this run (turning encryption back on): nothing to ask Windows for.
  if (dataKey && saved) return { state: "ready", recoverySaved: Boolean(saved.recoverySaved) };
  if (fromEnv) {
    dataKey = fromEnv;
    return { state: "ready", recoverySaved: true };
  }
  if (!saved) {
    if (!create) return { state: "unavailable", recoverySaved: false };
    if (protector.kind !== "dpapi") return { state: "unavailable", recoverySaved: false, message: "This machine has no Windows data protection. Set PCX_DATA_KEY to a 32-byte key (base64), for example from: openssl rand -base64 32." };
    const key = randomBytes(KEY_BYTES);
    const code = newRecoveryCode();
    const salt = randomBytes(16);
    const k: KeyFile = {
      v: 1,
      created: new Date().toISOString(),
      dpapi: await protector.protect(key.toString("base64")),
      recovery: { salt: salt.toString("base64"), wrapped: seal(recoveryWrapKey(code, salt), key, "pcx-recovery") },
      recoveryCode: seal(key, Buffer.from(code, "utf8"), "pcx-recovery-code")
    };
    writeKeyFile(root, k);
    dataKey = key;
    return { state: "created", recoveryKey: code, recoverySaved: false };
  }
  if (saved.dpapi && protector.kind === "dpapi") {
    try {
      const key = Buffer.from(await protector.unprotect(saved.dpapi), "base64");
      if (key.length === KEY_BYTES) {
        dataKey = key;
        return { state: "ready", recoverySaved: Boolean(saved.recoverySaved) };
      }
    } catch {
      /* another Windows account or PC: needs the recovery key */
    }
  }
  return { state: "needs-recovery", recoverySaved: Boolean(saved.recoverySaved), message: "The client data on this machine was locked by another Windows account or PC. Unlock it with your recovery key." };
}

/** Unlocks with the recovery key, then protects the key with this Windows account so it opens by itself next time. False when the recovery key is wrong. */
export async function recoverWith(code: string, opts: { protector?: Protector; root?: string } = {}): Promise<boolean> {
  const root = opts.root ?? dataRoot();
  const protector = opts.protector ?? defaultProtector();
  const saved = readKeyFile(root);
  if (!saved) return false;
  let key: Buffer;
  try {
    key = open(recoveryWrapKey(code, Buffer.from(saved.recovery.salt, "base64")), saved.recovery.wrapped, "pcx-recovery");
  } catch {
    return false;
  }
  if (protector.kind === "dpapi") saved.dpapi = await protector.protect(key.toString("base64"));
  writeKeyFile(root, saved);
  dataKey = key;
  required = true;
  return true;
}

/** The recovery key, for the Windows user who can already unlock the data; undefined when locked. */
export function recoveryKey(root = dataRoot()): string | undefined {
  const key = currentKey();
  const saved = readKeyFile(root);
  if (!key || !saved) return undefined;
  try {
    return open(key, saved.recoveryCode, "pcx-recovery-code").toString("utf8");
  } catch {
    return undefined;
  }
}

/** Records that the recovery key has been saved somewhere safe (so the reminder stops). */
export function markRecoverySaved(root = dataRoot()): void {
  const saved = readKeyFile(root);
  if (!saved) return;
  saved.recoverySaved = new Date().toISOString();
  writeKeyFile(root, saved);
}

/** When the key was made, whether its recovery key was saved, and when plain files were last encrypted. */
export function keyInfo(root = dataRoot()): { enabled: boolean; exists: boolean; created?: string; recoverySaved?: string; migrated?: string; clientKeys: number; fromEnv: boolean; unlocked: boolean } {
  const saved = readKeyFile(root);
  // Only a migration to per-client keys counts: an older note means the files still need moving over.
  const note = existsSync(migratedFile(root)) ? readFileSync(migratedFile(root), "utf8").trim() : "";
  const migrated = note.startsWith(MIGRATION_NOTE) ? note.slice(MIGRATION_NOTE.length) : undefined;
  return { enabled: encryptionEnabled(root), exists: Boolean(saved), created: saved?.created, recoverySaved: saved?.recoverySaved, migrated, clientKeys: countClientKeys(root), fromEnv: Boolean(process.env.PCX_DATA_KEY), unlocked: dataKeyReady() };
}

// ------------------------------------------------------------------ one key per client

/** Each client folder's own data key, wrapped with the machine key. */
const CLIENT_KEY_FILE = "client-key.json";
/** The key id written in files encrypted with the machine key (files every client shares). */
const MACHINE_KID = "m";
/** Files and folders directly in the root that every client shares: these use the machine key. */
const SHARED_FILES = new Set(["clients.json", "dashboard.key"]);
const SHARED_DIRS = new Set(["checklists", "brand"]);
/** What the migration note starts with once files use per-client keys. */
const MIGRATION_NOTE = "v2 ";

interface ClientKeyFile {
  v: 1;
  id: string;
  created: string;
  /** The client's key, encrypted with the machine key. */
  wrapped: string;
}
interface ClientKey {
  id: string;
  key: Buffer;
}
/** Client keys unwrapped in this run, by folder. */
const clientKeys = new Map<string, ClientKey>();

/** The client folder whose key a file is written with, or undefined for the machine key (shared files, files outside the data folder). */
function keyFolder(file: string): string | undefined {
  const root = resolve(dataRoot());
  const rel = relative(root, resolve(file));
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return undefined;
  const parts = rel.split(/[\\/]/);
  const top = parts[0]!.toLowerCase();
  if (top === "clients") return parts.length > 2 ? join(root, "clients", parts[1]!) : undefined;
  const shared = parts.length === 1 ? SHARED_FILES.has(top) : SHARED_DIRS.has(top);
  return shared ? undefined : root;
}

function writeJsonFile(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  renameSync(tmp, file);
}

/** A client folder's key: unwrapped from its client-key.json (made first when allowed and there's none). */
function clientKey(folder: string, machine: Buffer, create: boolean): ClientKey | undefined {
  const file = join(folder, CLIENT_KEY_FILE);
  const cached = clientKeys.get(folder);
  if (cached && existsSync(file)) return cached;
  clientKeys.delete(folder);
  let ck: ClientKey | undefined;
  if (existsSync(file)) {
    const saved = JSON.parse(readFileSync(file, "utf8")) as ClientKeyFile;
    try {
      ck = { id: saved.id, key: open(machine, saved.wrapped, `client-key:${saved.id}`) };
    } catch {
      throw new Error(`The client key in ${folder} couldn't be unlocked: it was made with another machine key.`);
    }
  } else if (create) {
    ck = { id: randomBytes(8).toString("hex"), key: randomBytes(KEY_BYTES) };
    const saved: ClientKeyFile = { v: 1, id: ck.id, created: new Date().toISOString(), wrapped: seal(machine, ck.key, `client-key:${ck.id}`) };
    writeJsonFile(file, saved);
  }
  if (ck) clientKeys.set(folder, ck);
  return ck;
}

/** The key for reading a file: the client key in the nearest folder above it that has one. */
function clientKeyAbove(file: string, machine: Buffer): ClientKey | undefined {
  let dir = dirname(resolve(file));
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, CLIENT_KEY_FILE))) return clientKey(dir, machine, false);
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return undefined;
}

/** How many client keys there are under the folder (Default's and each client's). */
function countClientKeys(root: string): number {
  const dir = join(root, "clients");
  const subs = existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(dir, d.name)) : [];
  return [root, ...subs].filter((f) => existsSync(join(f, CLIENT_KEY_FILE))).length;
}

/**
 * Destroys a client folder's key (before the folder itself is removed): anything encrypted with it,
 * including copies kept elsewhere, can't be read again.
 */
export function forgetClientKey(folder: string): void {
  clientKeys.delete(folder);
  rmSync(join(folder, CLIENT_KEY_FILE), { force: true });
}

// ------------------------------------------------------------------ files

/** The additional data bound into each file: its name (and the key id), so files can't be swapped for one another. */
const aadOf = (file: string, kid?: string) => (kid ? `${basename(file).toLowerCase()}:${kid}` : basename(file).toLowerCase());

/** Whether a file's text is encrypted (by any version). */
export const isEncrypted = (text: string) => text.startsWith(ENC_PREFIX) || text.startsWith(V1_PREFIX);
/** Encrypted by the first version (one machine key), so the migration moves it to its client's key. */
const isOldFormat = (text: string) => text.startsWith(V1_PREFIX);

function keyForWrite(): Buffer | undefined {
  const key = currentKey();
  if (!key && required) throw new DataLockedError();
  return key;
}

/** Encrypts text for a file (or returns it unchanged when encryption isn't in use: the hosted site's own caches). */
export function encryptFor(file: string, text: string): string {
  if (writePlain) return text;
  const machine = keyForWrite();
  if (!machine) return text;
  const folder = keyFolder(file);
  const ck = folder ? clientKey(folder, machine, true) : undefined;
  const kid = ck?.id ?? MACHINE_KID;
  return `${ENC_PREFIX}${kid}:${seal(ck?.key ?? machine, Buffer.from(text, "utf8"), aadOf(file, kid))}`;
}

/** The key and sealed data for an encrypted file's text. */
function keyToRead(file: string, text: string, machine: Buffer): { key: Buffer; sealed: string; aad: string } {
  if (isOldFormat(text)) return { key: machine, sealed: text.slice(V1_PREFIX.length), aad: aadOf(file) };
  const rest = text.slice(ENC_PREFIX.length);
  const at = rest.indexOf(":");
  const kid = rest.slice(0, at);
  const sealed = rest.slice(at + 1);
  if (kid === MACHINE_KID) return { key: machine, sealed, aad: aadOf(file, kid) };
  const ck = clientKeyAbove(file, machine);
  if (ck?.id !== kid) throw new Error(`${basename(file)} was encrypted for another client (or its client was removed), so it can't be read here.`);
  return { key: ck.key, sealed, aad: aadOf(file, kid) };
}

/** Decrypts text read from a file; plain text (written before encryption) is returned as it is. */
export function decryptFrom(file: string, text: string): string {
  if (!isEncrypted(text)) return text;
  const machine = currentKey();
  if (!machine) throw new DataLockedError();
  const { key, sealed, aad } = keyToRead(file, text.trim(), machine);
  try {
    return open(key, sealed.trim(), aad).toString("utf8");
  } catch {
    throw new Error(`${basename(file)} couldn't be decrypted: it was changed, or encrypted with another key.`);
  }
}

/** Reads a file like readFileSync(file, "utf8"), decrypting it. */
export function readSecure(file: string): string {
  return decryptFrom(file, readFileSync(file, "utf8"));
}

/** Writes a file encrypted, through a temporary file so a crash never leaves half a file. */
export function writeSecure(file: string, text: string): void {
  const body = encryptFor(file, text);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, body, { mode: 0o600 });
  try {
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** Background writes still going, by file, so writes to one file land in order. */
const writing = new Map<string, Promise<void>>();

/** Waits until every background write (writeSecureAsync) has finished, for example before reading a copy back. */
export async function secureWritesDone(): Promise<void> {
  await Promise.all([...writing.values()]);
}

/**
 * writeSecure for big files (caches): encrypts, then writes without holding up the server while the disk
 * (and, on Windows, the virus scanner) deals with the file. Writes to the same file are queued in order.
 */
export function writeSecureAsync(file: string, text: string): Promise<void> {
  const body = slowStep(`encrypting ${basename(file)}`, () => encryptFor(file, text));
  const run = async () => {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(tmp, body, { mode: 0o600 });
    try {
      await rename(tmp, file);
    } catch (e) {
      await rm(tmp, { force: true });
      throw e;
    }
  };
  const next = (writing.get(file) ?? Promise.resolve()).then(run, run);
  const settled = next.catch(() => undefined);
  writing.set(file, settled);
  void settled.then(() => { if (writing.get(file) === settled) writing.delete(file); });
  return next;
}

/** Reads a JSON file written with writeSecureJson (or a plain one); undefined when it doesn't exist. */
export function readSecureJson<T>(file: string): T | undefined {
  return existsSync(file) ? (JSON.parse(readSecure(file)) as T) : undefined;
}

/** Writes a value as encrypted JSON. */
export function writeSecureJson(file: string, value: unknown, space?: number): void {
  writeSecure(file, JSON.stringify(value, null, space));
}

/** Appends one line to a log, encrypted on its own so appending stays cheap. */
export function appendSecureLine(file: string, line: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  appendFileSync(file, `${encryptFor(file, line)}\n`, { mode: 0o600 });
}

/** A log's lines, decrypted (plain lines from before encryption as they are). Lines that can't be decrypted are left out. */
export function readSecureLines(file: string): string[] {
  if (!existsSync(file)) return [];
  const out: string[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(decryptFrom(file, line));
    } catch {
      /* damaged or another key: skip */
    }
  }
  return out;
}

// ------------------------------------------------------------------ encrypting what's already there

/** Files that are not client data and stay as they are. */
const SKIP = new Set(["keys.json", "encrypted.txt", "encryption.json", CLIENT_KEY_FILE]);
const SKIP_EXT = /\.(png|jpe?g|gif|svg|ico|tmp|imported)$/i;

function* walk(dir: string): Generator<string> {
  if (!existsSync(dir)) return;
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, d.name);
    if (d.isDirectory()) yield* walk(p);
    else if (d.isFile() && !SKIP.has(d.name) && !SKIP_EXT.test(d.name)) yield p;
  }
}

const LOGS = /\.log$/i;

/** Plain files under the folder that still need encrypting (for pcx security status). */
export function plainFiles(root = dataRoot()): string[] {
  const out: string[] = [];
  for (const f of walk(root)) {
    if (statSync(f).size === 0) continue;
    const text = readFileSync(f, "utf8");
    const plain = LOGS.test(f) ? text.split("\n").some((l) => l.trim() && !isEncrypted(l)) : !isEncrypted(text);
    if (plain) out.push(f);
  }
  return out;
}

/** Whether text (a whole file or a log line) still needs encrypting with its client's key: plain, or the first version's format. */
const needsWork = (text: string) => !isEncrypted(text) || isOldFormat(text);

/** Files that are plain or in the first version's format (one machine key), so need encrypting again. */
function filesToEncrypt(root: string): string[] {
  const out: string[] = [];
  for (const f of walk(root)) {
    if (statSync(f).size === 0) continue;
    const text = readFileSync(f, "utf8");
    if (LOGS.test(f) ? text.split("\n").some((l) => l.trim() && needsWork(l)) : needsWork(text)) out.push(f);
  }
  return out;
}

/** Encrypts text with its client's key: plain text as it is, the first version's format decrypted first. */
const reseal = (file: string, text: string) => (needsWork(text) ? encryptFor(file, decryptFrom(file, text)) : text);

/**
 * Encrypts every plain file under the folder (every client's too) with its client's key, in place,
 * and moves files from the first version (one machine key) onto their client's key. Safe to run
 * again: files already done are left alone.
 */
export function encryptExisting(root = dataRoot()): { encrypted: number; failed: string[] } {
  if (!keyForWrite()) throw new DataLockedError();
  let encrypted = 0;
  const failed: string[] = [];
  for (const f of filesToEncrypt(root)) {
    try {
      const text = readFileSync(f, "utf8");
      const body = LOGS.test(f) ? text.split("\n").filter((l) => l.trim()).map((l) => `${reseal(f, l.trim())}\n`).join("") : reseal(f, text);
      writeSecureRaw(f, body);
      encrypted++;
    } catch {
      failed.push(f);
    }
  }
  mkdirSync(root, { recursive: true, mode: 0o700 });
  writeFileSync(migratedFile(root), `${MIGRATION_NOTE}${new Date().toISOString()}`, { mode: 0o600 });
  return { encrypted, failed };
}

/** Replaces a file's contents as they are (already encrypted line by line). */
function writeSecureRaw(file: string, body: string): void {
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, body, { mode: 0o600 });
  renameSync(tmp, file);
}

/** Files under the folder that are encrypted (whole or some log lines). */
function encryptedFiles(root: string): string[] {
  return [...walk(root)].filter((f) => readFileSync(f, "utf8").split("\n").some((l) => isEncrypted(l)));
}

/** Turns every encrypted file under the folder back into plain text, in place (needs the key). */
export function decryptExisting(root = dataRoot()): { decrypted: number; failed: string[] } {
  let decrypted = 0;
  const failed: string[] = [];
  for (const f of encryptedFiles(root)) {
    try {
      const text = readFileSync(f, "utf8");
      const body = LOGS.test(f) ? text.split("\n").filter((l) => l.trim()).map((l) => `${decryptFrom(f, l)}\n`).join("") : decryptFrom(f, text);
      writeSecureRaw(f, body);
      decrypted++;
    } catch {
      failed.push(f);
    }
  }
  return { decrypted, failed };
}

/** The result of turning encryption on or off. */
export interface EncryptionChange {
  ok: boolean;
  /** Files encrypted (on) or turned back into plain text (off). */
  files: number;
  /** A new recovery key, when turning it on made the key. */
  recoveryKey?: string;
  message?: string;
}

/**
 * Turns encryption of client data on this machine on or off, and changes the files to match.
 * On: makes the key if there isn't one (Windows) and encrypts every file. Off: needs the key to turn
 * the encrypted files back into plain text; keys.json is kept, so turning it on again uses the same
 * key and recovery key. Called by pcx data encryption and the Settings page.
 */
export async function setEncryption(on: boolean, opts: { protector?: Protector; root?: string } = {}): Promise<EncryptionChange> {
  const root = opts.root ?? dataRoot();
  const protector = opts.protector ?? defaultProtector();
  if (on) {
    const wasOn = encryptionEnabled(root);
    writeSetting(root, true);
    const r = await unlockData({ root, protector });
    if (r.state === "needs-recovery" || r.state === "unavailable") {
      // Put the setting back as it was: a locked folder stays as it is until it's unlocked.
      if (!wasOn) {
        writeSetting(root, false);
        writePlain = true;
        required = false;
      }
      return { ok: false, files: 0, message: r.message ?? "The key couldn't be unlocked: unlock it first with pcx data unlock." };
    }
    const done = encryptExisting(root);
    return { ok: done.failed.length === 0, files: done.encrypted, recoveryKey: r.recoveryKey, message: done.failed.length ? `Couldn't encrypt: ${done.failed.join(", ")}` : undefined };
  }
  if (!currentKey() && encryptedFiles(root).length) {
    const r = await loadKey(root, protector, false);
    if (r.state !== "ready") return { ok: false, files: 0, message: "The encrypted files can't be opened here: unlock them first with pcx data unlock." };
  }
  const done = decryptExisting(root);
  if (done.failed.length) return { ok: false, files: done.decrypted, message: `Couldn't turn these back into plain text, so encryption stays on: ${done.failed.join(", ")}` };
  writeSetting(root, false);
  writePlain = true;
  required = false;
  return { ok: true, files: done.decrypted };
}
