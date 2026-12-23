import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { sanitizePublicScorecard } from '../../client/src/utils/offlineScorecard.js';
import { applyDelivery, createInitialMatchState } from '../src/services/cricket/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(__dirname, '../../client');

const readPngDimensions = (filePath) => {
  const buf = fs.readFileSync(filePath);
  // PNG signature (8 bytes) + IHDR length (4) + "IHDR" (4) + width (4 BE) + height (4 BE)
  expect(buf.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
};

describe('Task 25 — Offline Scorecard PWA Assets & Sanitizer', () => {
  it('provides a valid web app manifest with required branding and exact PNG icon dimensions', () => {
    const manifestPath = path.join(clientDir, 'public/manifest.webmanifest');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

    expect(manifest.name).toBe('Krikbuzz Live');
    expect(manifest.short_name).toBe('Krikbuzz');
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/');
    expect(manifest.background_color).toBe('#080D17');
    expect(manifest.theme_color).toBe('#080D17');
    expect(Array.isArray(manifest.icons)).toBe(true);

    const icon192 = manifest.icons.find((i) => i.sizes === '192x192' && i.purpose === 'any');
    const icon512 = manifest.icons.find((i) => i.sizes === '512x512' && i.purpose === 'any');
    const maskable512 = manifest.icons.find(
      (i) => i.sizes === '512x512' && i.purpose === 'maskable'
    );
    expect(icon192).toBeDefined();
    expect(icon512).toBeDefined();
    expect(maskable512).toBeDefined();

    for (const [icon, expected] of [
      [icon192, 192],
      [icon512, 512],
      [maskable512, 512],
    ]) {
      const dims = readPngDimensions(path.join(clientDir, 'public', icon.src.replace(/^\//, '')));
      expect(dims).toEqual({ width: expected, height: expected });
    }
  });

  it('never intercepts private API, non-GET, or WebSocket requests in service worker template', () => {
    const swSource = fs.readFileSync(path.join(clientDir, 'sw.js'), 'utf8');
    expect(swSource).toContain("request.method !== 'GET'");
    expect(swSource).toContain("url.pathname.startsWith('/api/')");
    expect(swSource).toContain("url.pathname.startsWith('/ws')");
    expect(swSource).toContain("request.headers.has('authorization')");
    expect(swSource).toContain("cache: 'reload'");
    expect(swSource).toContain('caches.delete(key)');
  });

  it('sanitizes full scorecards strictly and rejects incomplete/partial WS payloads and private fields', () => {
    let state = createInitialMatchState({ oversPerInnings: 2 });
    // Advance into innings 2 (12 legal balls + 1 ball in inn 2)
    for (let i = 0; i < 13; i += 1) {
      state = applyDelivery(state, { type: 'runs', runs: i === 0 ? 4 : 1 }).state;
    }

    const validMatch = {
      matchId: 'demo',
      cycleId: 1,
      lastSeq: 13,
      status: 'in_progress',
      updatedAt: '2026-12-23T10:00:00.000Z',
      token: 'secret-jwt-should-be-stripped',
      user: { email: 'private@example.com' },
      chatMessages: [{ text: 'private chat' }],
      predictions: [{ bucket: '6-10' }],
      state,
    };

    const sanitized = sanitizePublicScorecard(validMatch, '2026-12-23T10:00:01.000Z');
    expect(sanitized).not.toBeNull();
    expect(sanitized.matchId).toBe('demo');
    expect(sanitized.cycleId).toBe(1);
    expect(sanitized.lastSeq).toBe(13);
    expect(sanitized.savedAt).toBe('2026-12-23T10:00:01.000Z');
    expect(sanitized.state.completedInnings).toHaveLength(1);
    expect(sanitized.state.completedInnings[0].currentOverDeliveries).toEqual([]);
    expect(sanitized.state.currentInnings.inningsNumber).toBe(2);

    // Ensure private fields are completely stripped
    const serialized = JSON.stringify(sanitized);
    expect(serialized).not.toContain('secret-jwt-should-be-stripped');
    expect(serialized).not.toContain('private@example.com');
    expect(serialized).not.toContain('private chat');
    expect(serialized).not.toContain('chatMessages');
    expect(serialized).not.toContain('predictions');

    // Reject incomplete raw partial payload (missing teams/config)
    expect(
      sanitizePublicScorecard({
        matchId: 'demo',
        cycleId: 1,
        lastSeq: 13,
        state: { currentInnings: state.currentInnings },
      })
    ).toBeNull();

    // Reject innings 2 snapshot missing completedInnings[0]
    expect(
      sanitizePublicScorecard({
        matchId: 'demo',
        cycleId: 1,
        lastSeq: 13,
        state: { ...state, completedInnings: [] },
      })
    ).toBeNull();

    // Reject completed match missing final innings in completedInnings
    let doneState = state;
    while (doneState.status !== 'completed') {
      doneState = applyDelivery(doneState, { type: 'runs', runs: 4 }).state;
    }
    expect(
      sanitizePublicScorecard({
        matchId: 'demo',
        cycleId: 1,
        lastSeq: 20,
        status: 'completed',
        state: { ...doneState, completedInnings: [doneState.completedInnings[0]] },
      })
    ).toBeNull();

    // Accept complete match with both completed innings
    const doneSaved = sanitizePublicScorecard({
      matchId: 'demo',
      cycleId: 1,
      lastSeq: 20,
      status: 'completed',
      state: doneState,
    });
    expect(doneSaved).not.toBeNull();
    expect(doneSaved.state.completedInnings).toHaveLength(2);
    expect(doneSaved.state.result).toBeTruthy();
  });
});
