/**
 * File storage for local mode: one folder per organisation, one JSON file per key. Writes go to a
 * temporary file and are renamed into place. Conditional writes are safe within one process (local
 * mode runs one); the hosted site uses Azure Table storage instead.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { assertId } from "../tenancy/context.js";
import { assertPath, type Backend, type Versioned } from "./store.js";

const etagOf = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 32);

/** A Backend kept in files under `root`. */
export class FileBackend implements Backend {
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(private readonly root: string) {}

  /** Reads a value. */
  async get(partition: string, key: string): Promise<Versioned | undefined> {
    try {
      const value = await readFile(this.file(partition, key), "utf8");
      return { value, etag: etagOf(value) };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw e;
    }
  }

  /** Writes a value, conditionally when `ifMatch` is given. */
  async put(partition: string, key: string, value: string, ifMatch?: string | null): Promise<boolean> {
    const f = this.file(partition, key);
    return this.locked(f, async () => {
      if (ifMatch !== undefined) {
        const cur = await this.get(partition, key);
        if (ifMatch === null ? cur !== undefined : cur?.etag !== ifMatch) return false;
      }
      await mkdir(dirname(f), { recursive: true });
      const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(tmp, value, "utf8");
      await rename(tmp, f);
      return true;
    });
  }

  /** Removes a value. */
  async delete(partition: string, key: string): Promise<void> {
    const f = this.file(partition, key);
    await this.locked(f, () => rm(f, { force: true }));
  }

  /** Lists keys with a prefix. */
  async list(partition: string, prefix: string): Promise<string[]> {
    assertId(partition, "organisation");
    const base = join(this.root, partition);
    const out: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
        throw e;
      }
      for (const d of entries) {
        const p = join(dir, d.name);
        if (d.isDirectory()) await walk(p);
        else if (d.name.endsWith(".json")) {
          const key = relative(base, p).split(sep).join("/").slice(0, -".json".length);
          if (key.startsWith(prefix)) out.push(key);
        }
      }
    };
    await walk(base);
    return out.sort((a, b) => {
      if (a < b) return -1;
      if (a > b) return 1;
      return 0;
    });
  }

  private file(partition: string, key: string): string {
    assertId(partition, "organisation");
    assertPath(key);
    return join(this.root, partition, ...key.split("/")) + ".json";
  }

  private locked<T>(file: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(file) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.locks.set(file, next.catch(() => undefined));
    return next;
  }
}
