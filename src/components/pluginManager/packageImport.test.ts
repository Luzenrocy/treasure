import { describe, expect, it } from 'vitest';
import { hostFileBaseName, zipBaseName } from './packageImport';

describe('hostFileBaseName', () => {
  it('handles POSIX and Windows paths and trailing separators', () => {
    expect(hostFileBaseName('/Users/dev/folder')).toBe('folder');
    expect(hostFileBaseName('C:\\Users\\Administrator\\Downloads')).toBe('Downloads');
    expect(hostFileBaseName('C:\\Users\\Administrator\\Downloads\\')).toBe('Downloads');
    expect(hostFileBaseName('C:/Users/Administrator/Downloads/')).toBe('Downloads');
  });

  it('keeps a bare name and an empty path stable', () => {
    expect(hostFileBaseName('folder')).toBe('folder');
    expect(hostFileBaseName('')).toBe('');
  });
});

describe('zipBaseName', () => {
  it('handles POSIX paths', () => {
    expect(zipBaseName('/Users/dev/My Plugin.zip')).toBe('My Plugin');
  });

  it('handles Windows paths returned by the dialog plugin', () => {
    expect(zipBaseName('C:\\Users\\Administrator\\Desktop\\my-plugin.zip')).toBe('my-plugin');
  });

  it('handles mixed separators and uppercase extension', () => {
    expect(zipBaseName('C:/Users/Administrator/Downloads/plugin.ZIP')).toBe('plugin');
  });

  it('never leaks a drive letter or colon into the directory name', () => {
    expect(zipBaseName('D:\\插件包.zip')).not.toContain(':');
    expect(zipBaseName('D:\\插件包.zip')).toBe('插件包');
  });

  it('replaces characters that are invalid in Windows file names', () => {
    expect(zipBaseName('C:\\tmp\\a<b>:c?d|e*.zip')).toBe('a_b__c_d_e_');
  });

  it('falls back to plugin for an empty or bare name', () => {
    expect(zipBaseName('')).toBe('plugin');
    expect(zipBaseName('/some/dir/.zip')).toBe('plugin');
  });
});