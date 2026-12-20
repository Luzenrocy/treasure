import { sep } from '@tauri-apps/api/path';

export function normalizeHostPath(path: string): string {
  return sep() === '\\' ? path.replace(/\//g, '\\') : path;
}

export function joinHostPath(directory: string, ...segments: string[]): string {
  const separator = sep();
  const base = normalizeHostPath(directory);
  if (segments.length === 0) return base;
  const prefix = !base || base.endsWith(separator) ? base : base + separator;
  return prefix + segments.join(separator);
}

export interface FileGrant {
  id: string;
  name: string;
  kind: 'file';
}

export interface DirectoryGrant {
  id: string;
  name: string;
  kind: 'directory';
}

export interface GrantRecord {
  pluginCode: string;
  path: string;
  kind: 'file' | 'directory';
  access?: 'read' | 'write' | 'read_write';
  selectedDirectory?: { recursive: boolean };
  /** Present only when this reference descends from a durable access grant. */
  rootGrantId?: string;
}

/** Lexical containment guard for host-issued references. Symlink resolution
 * remains the native filesystem boundary's responsibility. */
export function isPathWithinGrantedRoot(targetPath: string, rootPath: string): boolean {
  const target = normalizePath(targetPath);
  const root = normalizePath(rootPath);
  return target === root || target.startsWith(root.endsWith('/') ? root : `${root}/`);
}

/**
 * Keeps host-side paths out of the plugin message protocol. A reference only
 * resolves for the plugin that received it from a system dialog or storage.
 */
export class FileGrantService {
  private sequence = 0;
  private readonly grants = new Map<string, GrantRecord>();
  private readonly installations = new Map<string, number>();

  installation(pluginCode: string): number {
    return this.installations.get(pluginCode) ?? 0;
  }

  revokePlugin(pluginCode: string): void {
    this.installations.set(pluginCode, this.installation(pluginCode) + 1);
    for (const [id, record] of this.grants) {
      if (record.pluginCode === pluginCode) this.grants.delete(id);
    }
  }

  grantFile(pluginCode: string, path: string, rootGrantId?: string): FileGrant {
    return this.grant(pluginCode, path, 'file', 'read', rootGrantId) as FileGrant;
  }

  /** Grants a path returned by the native Save dialog. It is write-only until written. */
  grantWritableFile(pluginCode: string, path: string): FileGrant {
    return this.grant(pluginCode, path, 'file', 'write') as FileGrant;
  }

  completeFileWrite(pluginCode: string, id: string): FileGrant | undefined {
    const record = this.grants.get(id);
    if (record?.pluginCode !== pluginCode || record.kind !== 'file' || record.access === 'read') return undefined;
    record.access = 'read_write';
    return { id, name: hostBaseName(record.path), kind: 'file' };
  }

  grantSelectedDirectory(pluginCode: string, path: string, recursive = false): DirectoryGrant {
    return this.grant(pluginCode, path, 'directory', undefined, undefined, { recursive }) as DirectoryGrant;
  }

  takeSelectedDirectory(pluginCode: string, id: string): Readonly<GrantRecord> | undefined {
    const record = this.getDirectoryGrant(pluginCode, id);
    if (!record?.selectedDirectory) return undefined;
    this.grants.delete(id);
    return record;
  }

  grantDirectory(pluginCode: string, path: string, rootGrantId?: string): DirectoryGrant {
    const existing = Array.from(this.grants.entries()).find(([, record]) => record.pluginCode === pluginCode && record.kind === 'directory'
        && record.path === path && record.rootGrantId === rootGrantId && !record.selectedDirectory);
    if (existing) return { id: existing[0], name: hostBaseName(path), kind: 'directory' };
    const grant = this.grant(pluginCode, path, 'directory', undefined, rootGrantId) as DirectoryGrant;
    return grant;
  }

  /** Issues a fresh, session-scoped reference for a durable authorization. */
  issueDirectoryReference(pluginCode: string, path: string, rootGrantId: string): DirectoryGrant {
    return this.grant(pluginCode, path, 'directory', undefined, rootGrantId) as DirectoryGrant;
  }

  /** Restores a host-persisted access grant after an application restart. */
  restoreDirectory(pluginCode: string, id: string, path: string, name: string): DirectoryGrant {
    this.grants.set(id, { pluginCode, path, kind: 'directory', rootGrantId: id });
    this.advanceSequence(id);
    return { id, name, kind: 'directory' };
  }

  getDirectoryGrant(pluginCode: string, id: string): Readonly<GrantRecord> | undefined {
    const record = this.grants.get(id);
    return record?.pluginCode === pluginCode && record.kind === 'directory' ? record : undefined;
  }

  getFileGrant(pluginCode: string, id: string): Readonly<GrantRecord> | undefined {
    const record = this.grants.get(id);
    return record?.pluginCode === pluginCode && record.kind === 'file' ? record : undefined;
  }

  getDirectoryPath(pluginCode: string, id: string): string | undefined { return this.resolveDirectory(pluginCode, id); }

  resolveFile(pluginCode: string, id: string): string | undefined {
    return this.resolve(pluginCode, id, 'file', 'read');
  }

  resolveWritableFile(pluginCode: string, id: string): string | undefined {
    return this.resolve(pluginCode, id, 'file', 'write');
  }

  resolveDirectory(pluginCode: string, id: string): string | undefined {
    return this.resolve(pluginCode, id, 'directory');
  }

  revokeDirectory(pluginCode: string, id: string): boolean {
    const path = this.resolveDirectory(pluginCode, id);
    if (!path) return false;
    this.grants.delete(id);
    return true;
  }

  revokeRootGrant(pluginCode: string, rootGrantId: string): void {
    for (const [id, record] of this.grants) {
      if (record.pluginCode === pluginCode && (id === rootGrantId || record.rootGrantId === rootGrantId)) this.grants.delete(id);
    }
  }

  resolveOutputPath(pluginCode: string, directoryId: string, fileName: string): string | undefined {
    if (!isPlainFileName(fileName)) return undefined;
    const directory = this.resolveDirectory(pluginCode, directoryId);
    return directory ? joinHostPath(directory, fileName) : undefined;
  }

  static resolveStoragePath(storageDirectory: string, key: string): string | undefined {
    const segments = key.split(/[\\/]/);
    if (segments.some(part => part === '..' || part === '')) return undefined;
    return joinHostPath(storageDirectory, ...segments);
  }

  private grant(pluginCode: string, path: string, kind: GrantRecord['kind'], access?: GrantRecord['access'], rootGrantId?: string, selectedDirectory?: GrantRecord['selectedDirectory']): FileGrant | DirectoryGrant {
    const id = `file-grant-${++this.sequence}`;
    // A reference returned directly by a system dialog is valid for this
    // bridge session without being durable. Durable authorization is attached
    // only by permissions.grantDirectory / restoreDirectory.
    this.grants.set(id, { pluginCode, path, kind, access, rootGrantId, selectedDirectory });
    return { id, name: hostBaseName(path), kind } as FileGrant | DirectoryGrant;
  }

  private advanceSequence(id: string) {
    const sequence = Number(id.replace('file-grant-', ''));
    if (Number.isFinite(sequence)) this.sequence = Math.max(this.sequence, sequence);
  }

  private resolve(pluginCode: string, id: string, kind: GrantRecord['kind'], access?: GrantRecord['access']): string | undefined {
    const record = this.grants.get(id);
    return record?.pluginCode === pluginCode && record.kind === kind
        && (!access || record.access === access || record.access === 'read_write') ? record.path : undefined;
  }
}

export const fileGrants = new FileGrantService();

function isPlainFileName(value: string): boolean {
  return Boolean(value)
    && value !== '.'
    && value !== '..'
    && !value.includes('/')
    && !value.includes('\\');
}

export function hostBaseName(path: string): string {
  return hostPathWithForwardSlashes(path).split('/').filter(Boolean).pop() || path;
}

export function hostPathWithForwardSlashes(path: string): string {
  return sep() === '\\' ? path.replace(/\\/g, '/') : path;
}

function normalizePath(path: string): string {
  const unified = hostPathWithForwardSlashes(path);
  const prefix = unified.match(/^[A-Za-z]:\//)?.[0] ?? (unified.startsWith('/') ? '/' : '');
  const parts: string[] = [];
  for (const part of unified.slice(prefix.length).split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { parts.pop(); continue; }
    parts.push(part);
  }
  return `${prefix}${parts.join('/')}`;
}
