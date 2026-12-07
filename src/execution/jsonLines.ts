import { open } from 'node:fs/promises';

interface Log<T> {
  identity: string;
  offset: number;
  size: number;
  mtime: number;
  entries: T[];
}

/** Cache complete records. An incomplete trailing record is reread after the next append. */
export class JsonLines<T> {
  private readonly logs = new Map<string, Log<T>>();
  private readonly pending = new Map<string, Promise<readonly T[]>>();

  forget(file: string) {
    this.logs.delete(file);
  }

  read(file: string, tolerateInvalid = false): Promise<readonly T[]> {
    const previous = this.pending.get(file) ?? Promise.resolve([]);
    const next = previous.catch(() => []).then(() => this.refresh(file, tolerateInvalid));
    this.pending.set(file, next);
    return next.finally(() => {
      if (this.pending.get(file) === next) {
        this.pending.delete(file);
      }
    });
  }

  private async refresh(file: string, tolerateInvalid: boolean) {
    const handle = await open(file, 'r').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') {
        throw error;
      }
    });
    if (!handle) {
      this.forget(file);
      return [];
    }
    try {
      const stat = await handle.stat();
      const identity = `${stat.dev}:${stat.ino}`;
      let log = this.logs.get(file);
      if (
        !log ||
        log.identity !== identity ||
        stat.size < log.size ||
        (log.size === stat.size && stat.mtimeMs !== log.mtime)
      ) {
        log = { identity, offset: 0, size: 0, mtime: 0, entries: [] };
      }
      const entries: T[] = [];
      let offset = log.offset;
      if (offset < stat.size) {
        let tail = Buffer.alloc(0);
        for await (const chunk of handle.createReadStream({
          start: offset,
          end: stat.size - 1,
          autoClose: false,
        })) {
          const data = Buffer.concat([tail, chunk as Buffer]);
          let start = 0;
          let end: number;
          while ((end = data.indexOf(10, start)) >= 0) {
            if (end > start) {
              try {
                entries.push(JSON.parse(data.toString('utf8', start, end)) as T);
              } catch (error) {
                if (!tolerateInvalid) {
                  throw error;
                }
              }
            }
            offset += end + 1 - start;
            start = end + 1;
          }
          tail = data.subarray(start);
        }
      }
      for (const entry of entries) {
        log.entries.push(entry);
      }
      Object.assign(log, { offset, size: stat.size, mtime: stat.mtimeMs });
      this.logs.delete(file);
      this.logs.set(file, log);
      if (this.logs.size > 12) {
        this.logs.delete(this.logs.keys().next().value!);
      }
      return log.entries;
    } finally {
      await handle.close();
    }
  }
}
