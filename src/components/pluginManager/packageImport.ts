export interface PackageDirectoryEntry {
  name: string;
  isDirectory: boolean;
}

export interface PackageFileSystem {
  exists(path: string): Promise<boolean>;
  readDir(path: string): Promise<PackageDirectoryEntry[]>;
}

export type PackageRootResult =
  | { ok: true; value: string }
  | { ok: false; error: string };

/**
 * Extracts the base name of a selected ZIP file for use as a temp directory
 * suffix. The dialog plugin returns platform-native paths on Windows
 * (`C:\...\plugin.zip`), so both separators must be handled; otherwise the
 * whole path leaks into the directory name and `:` is rejected by Windows
 * (os error 123).
 */
export function zipBaseName(selectedPath: string): string {
  const fileName = selectedPath.replace(/\\/g, '/').split('/').pop() || '';
  const base = fileName.replace(/\.zip$/i, '').replace(/[<>:"|?*\x00-\x1f]/g, '_').trim();
  return base || 'plugin';
}

/**
 * Extracts the final segment from a path produced natively by the host OS.
 * On Windows the dialog plugin and `appDataDir()` use `\`; on POSIX they use
 * `/`. Callers should prefer this over `split('/')` whenever the value comes
 * from a native picker or the Tauri path API.
 */
export function hostFileBaseName(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '');
  return normalized.split('/').filter(Boolean).pop() || path;
}

/**
 * Normalizes either a directory package or a ZIP extraction directory to one
 * package root. A parent containing multiple packages is intentionally
 * rejected instead of choosing an arbitrary plugin.
 */
export async function findPluginPackageRoot(root: string, fs: PackageFileSystem): Promise<PackageRootResult> {
  if (await fs.exists(`${root}/manifest.json`)) return { ok: true, value: root };

  const entries = await fs.readDir(root);
  const candidates: string[] = [];
  for (const entry of entries) {
    if (entry.isDirectory && await fs.exists(`${root}/${entry.name}/manifest.json`)) {
      candidates.push(`${root}/${entry.name}`);
    }
  }

  return candidates.length === 1
    ? { ok: true, value: candidates[0] }
    : { ok: false, error: '请选择包含 manifest.json 的单个插件目录' };
}
