// Secrets are encrypted with Electron safeStorage (Windows DPAPI: this user, this machine).
// The file holds ciphertext only; plaintext stays in main-process memory.
import { safeStorage } from 'electron';
import { readJson, writeJson } from '../engine/store.mjs';
import { registerSecret } from '../engine/redact.mjs';

const FILE = 'secrets.enc.json';

export function createSecrets() {
  const load = () => readJson(FILE, {});
  // Register every stored value with the redactor so it can never reach a log.
  if (safeStorage.isEncryptionAvailable()) for (const [, b64] of Object.entries(load())) {
    try { registerSecret(safeStorage.decryptString(Buffer.from(b64, 'base64'))); } catch {}
  }
  return {
    has: (name) => Object.hasOwn(load(), name),
    get(name) {
      const b64 = load()[name];
      return b64 ? safeStorage.decryptString(Buffer.from(b64, 'base64')) : null;
    },
    set(name, value) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows encryption is not available');
      registerSecret(value);
      writeJson(FILE, { ...load(), [name]: safeStorage.encryptString(value).toString('base64') });
    },
    del(name) { const all = load(); delete all[name]; writeJson(FILE, all); },
  };
}
