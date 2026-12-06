// Targeting follows what the student WANTS, not only their course.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTargeting } from '../../engine/targeting.mjs';
import { quickFields } from '../../engine/cv.mjs';
import { presets } from '../../engine/targeting.mjs';

test('process student who wants mines: process skills, mining contacts and sectors', () => {
  const t = buildTargeting('Génie des Procédés', 'Je veux travailler dans les mines, traitement du minerai');
  assert.ok(t.keywords.includes('génie chimique'), 'skills from the course');
  assert.ok(t.keywords.includes('traitement minerai'), 'the student’s own topic');
  assert.ok(t.sectors[0] === 'mines' && t.sectors.includes('phosphates'));
  assert.ok(t.titles.includes('chef de mine'));
  assert.ok(!t.titles.includes("chef d'atelier"), 'no unrelated field dragged in by a shared word');
});

test('mining student who wants the food industry: the wish wins for sectors', () => {
  const t = buildTargeting('Génie Minéral', 'je préfère l’industrie agroalimentaire, qualité');
  assert.equal(t.sectors[0], 'agroalimentaire');
  assert.ok(t.titles.includes('responsable qualité'));
  assert.ok(t.keywords.includes('flottation'), 'still lists what they know');
  assert.ok(!t.keywords.some((k) => /préf|l’/.test(k)), 'no filler words');
});

test('no wish: course decides everything', () => {
  const t = buildTargeting('Génie Électrique', '');
  assert.ok(t.sectors.includes('énergie') && t.titles.includes('responsable automatisme'));
});

test('unknown course and wish: empty lists, the student fills them', () => {
  assert.deepEqual(buildTargeting('Option XYZ', ''), { keywords: [], titles: [], sectors: [] });
});

test('lists are bounded', () => {
  const t = buildTargeting('Génie Industriel', Array(40).fill('lean, logistique, supply chain, qualité totale').join(', '));
  assert.ok(t.keywords.length <= 20 && t.titles.length <= 12 && t.sectors.length <= 10);
});

test('course read from the CV: the stated "Génie …" line wins over guesses', () => {
  assert.equal(quickFields('Elève ingénieur en Génie des Procédés à l’ENSMR, stage en mine', presets()).course, 'Génie des Procédés');
});
