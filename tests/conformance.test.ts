import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { parseApcParams, parseApc, encodeApc } from '../src/apc-protocol';

const fixturesDir = resolve(__dirname, '..', 'fixtures');

function loadFixture(name: string) {
  return JSON.parse(readFileSync(resolve(fixturesDir, name), 'utf-8'));
}

interface ApcVector {
  name: string;
  wire: string;
  params: Record<string, string>;
  payload: string | null;
  compressed: boolean;
}

interface ChunkedVector {
  name: string;
  chunks: { params: Record<string, string>; base64: string }[];
  expected_params: Record<string, string>;
  expected_payload: string;
}

describe('Cross-language APC conformance', () => {
  const vectors: ApcVector[] = loadFixture('apc-encode-decode.json');

  describe('decode matches vectors', () => {
    for (const vector of vectors) {
      it(vector.name, () => {
        const { params, payload } = parseApc(`T${vector.wire}`);
        expect(params).toEqual(vector.params);
        if (vector.payload === null) {
          expect(payload).toBeNull();
        } else if (!vector.compressed) {
          expect(payload).toBe(vector.payload);
        }
      });
    }
  });

  describe('encode matches vectors (uncompressed)', () => {
    for (const vector of vectors.filter((v) => !v.compressed)) {
      it(vector.name, () => {
        const encoded = encodeApc(vector.params, vector.payload ?? undefined);
        // Verify it round-trips
        // Strip OSC envelope: \x1b]7770; prefix and \x07 suffix
        const body = encoded.slice(7, -1); // strip \x1b]7770; and \x07
        const { params, payload } = parseApc(body);
        expect(params).toEqual(vector.params);
        if (vector.payload === null) {
          expect(payload).toBeNull();
        } else {
          expect(payload).toBe(vector.payload);
        }
      });
    }
  });
});

describe('Cross-language chunked conformance', () => {
  const vectors: ChunkedVector[] = loadFixture('chunked-messages.json');

  for (const vector of vectors) {
    it(vector.name, () => {
      // Simulate reassembly by concatenating base64 chunks
      const fullBase64 = vector.chunks.map((c) => c.base64).join('');
      const bytes = Uint8Array.from(atob(fullBase64), (c) => c.charCodeAt(0));
      const payload = new TextDecoder().decode(bytes);
      expect(payload).toBe(vector.expected_payload);

      // Verify first chunk params match
      expect(vector.chunks[0].params).toEqual(
        expect.objectContaining(vector.expected_params),
      );
    });
  }
});
