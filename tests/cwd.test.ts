// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { parseOsc7, parseOsc9Cwd } from '../src/cwd';

describe('parseOsc7', () => {
  it('reads a Unix path and decodes it', () => {
    expect(parseOsc7('file://myhost/home/sean/my%20dir')).toBe('/home/sean/my dir');
  });

  it('accepts an empty host', () => {
    expect(parseOsc7('file:///tmp')).toBe('/tmp');
  });

  it('turns a drive path into a Windows path', () => {
    expect(parseOsc7('file://PC/C:/Users/Sean')).toBe('C:\\Users\\Sean');
    expect(parseOsc7('file:///D:')).toBe('D:\\');
  });

  it('rejects other payloads', () => {
    expect(parseOsc7('http://example.com/x')).toBeNull();
    expect(parseOsc7('file://host')).toBeNull();
    expect(parseOsc7('file://host/%E0%A4%A')).toBeNull();
  });
});

describe('parseOsc9Cwd', () => {
  it('reads the 9;9 cwd form, quoted or not', () => {
    expect(parseOsc9Cwd('9;C:\\Users\\Sean')).toBe('C:\\Users\\Sean');
    expect(parseOsc9Cwd('9;"C:\\Program Files"')).toBe('C:\\Program Files');
  });

  it('ignores other OSC 9 uses', () => {
    expect(parseOsc9Cwd('4;1;50')).toBeNull();
    expect(parseOsc9Cwd('Build finished')).toBeNull();
    expect(parseOsc9Cwd('9;')).toBeNull();
  });
});
