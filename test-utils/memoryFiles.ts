/**
 * In-memory stand-ins for expo-file-system and its legacy API, sharing one set
 * of files. `failWrites` makes writes to a path throw, as a full disk would.
 */
export const files = new Map<string, Uint8Array>();
export const failWrites = new Set<string>();

function read(uri: string): Uint8Array {
  const bytes = files.get(uri);
  if (!bytes) throw new Error(`No such file: ${uri}`);
  return bytes;
}

function write(uri: string, bytes: Uint8Array): void {
  if (failWrites.has(uri)) throw new Error(`Cannot write: ${uri}`);
  files.set(uri, bytes);
}

class FileHandle {
  offset = 0;
  constructor(private readonly uri: string) {}
  get size() {
    return read(this.uri).length;
  }
  readBytes(length: number) {
    const bytes = read(this.uri).slice(this.offset, this.offset + length);
    this.offset += bytes.length;
    return bytes;
  }
  writeBytes(bytes: Uint8Array) {
    write(this.uri, new Uint8Array(Buffer.concat([read(this.uri), bytes])));
  }
  close() {}
}

export const modernFileSystem = {
  File: class {
    constructor(private readonly uri: string) {}
    create() {
      files.set(this.uri, new Uint8Array());
    }
    open() {
      read(this.uri);
      return new FileHandle(this.uri);
    }
    delete() {
      files.delete(this.uri);
    }
  },
};

export const legacyFileSystem = {
  documentDirectory: 'file:///documents/',
  cacheDirectory: 'file:///cache/',
  EncodingType: { Base64: 'base64', UTF8: 'utf8' },
  async getInfoAsync(uri: string) {
    return { exists: files.has(uri), isDirectory: false };
  },
  async makeDirectoryAsync() {},
  async deleteAsync(uri: string) {
    files.delete(uri);
  },
  async readAsStringAsync(uri: string, options?: { encoding?: BufferEncoding }) {
    return Buffer.from(read(uri)).toString(options?.encoding ?? 'utf8');
  },
  async writeAsStringAsync(uri: string, text: string, options?: { encoding?: BufferEncoding }) {
    write(uri, new Uint8Array(Buffer.from(text, options?.encoding ?? 'utf8')));
  },
};
