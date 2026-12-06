// Guides: both languages complete, and every link passes the app's external-link allowlist.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GUIDES } from '../../ui/guides.js';
import { isSafeExternal } from '../../electron/security.mjs';

test('guides: FR and EN have the same steps; links are allowlisted https', () => {
  for (const g of GUIDES) {
    assert.ok(g.fr.title && g.en.title, g.id);
    assert.equal(g.fr.steps.length, g.en.steps.length, g.id);
    for (const [, url] of g.links) assert.ok(isSafeExternal(url), url);
  }
});
