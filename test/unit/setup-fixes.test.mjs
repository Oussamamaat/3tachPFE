import test from 'node:test';
import assert from 'node:assert/strict';
import { pickModel } from '../../engine/llm.mjs';
import { quickFields } from '../../engine/cv.mjs';
import { decode } from '../../engine/apply/harvest.mjs';

test('job pages: HTML-coded accents are kept (ReKrute writes &eacute;)', () => {
  assert.equal(decode('Rejoindre une &eacute;quipe &agrave; F&egrave;s &ndash; g&eacute;nie&nbsp;&amp; qualit&eacute; l&rsquo;ing&eacute;nieur &#233;t&#xE9; &Eacute;cole &ccedil;a'),
    'Rejoindre une équipe à Fès – génie & qualité l’ingénieur été École ça');
  assert.equal(decode('&unknown; &#0;'), '&unknown;  ');
});

test('a retired default model falls back to one the account lists', () => {
  assert.equal(pickModel('openrouter', ['google/gemma-4-31b-it:free', 'openrouter/free', 'openai/gpt-x']), 'openrouter/free');
  assert.equal(pickModel('openrouter', ['google/gemma-4-31b-it:free', 'openai/gpt-x']), 'google/gemma-4-31b-it:free');
  assert.equal(pickModel('gemini', ['gemini-3.5-flash', 'gemini-3.8-flash', 'gemini-3.8-flash-lite', 'gemini-3.8-pro']), 'gemini-3.8-flash-lite');
  assert.equal(pickModel('gemini', ['gemini-flash-latest', 'gemini-flash-lite-latest']), 'gemini-flash-lite-latest');
  assert.equal(pickModel('ollama', ['llama3.2:3b', 'qwen2.5:7b']), 'qwen2.5:7b');
  assert.equal(pickModel('ollama', []), null);
});

test('CV without a "Génie …" line: course, wish, city and first entry still read', () => {
  const cv = [
    'Achraf ALAOUI KASMI',
    'ÉLÈVE-INGÉNIEUR EN MAINTENANCE INDUSTRIELLE',
    'Stage PFE 2027 | Maintenance · Fiabilité',
    'Rabat, Maroc · +212 6 44 23 26 93 · a.b@example.ma',
    'PROFIL',
    'Recherche d’un stage PFE en 2027 en maintenance, fiabilité ou méthodes.',
    'EXPÉRIENCES INDUSTRIELLES',
    'Projet de fin d’année (PFA) 2026',
  ].join('\n');
  const q = quickFields(cv, []);
  assert.equal(q.course, 'Maintenance industrielle');
  assert.equal(q.wish, 'maintenance, fiabilité ou méthodes');
  assert.equal(q.city, 'Rabat');
  assert.equal(q.project, 'Projet de fin d’année (PFA) 2026');
  assert.equal(q.first_name, 'Achraf');
});
