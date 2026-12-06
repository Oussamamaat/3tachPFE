// Suggest a local model only when the laptop can run one.
import { execFile } from 'node:child_process';
import os from 'node:os';

function run(cmd, args) {
  return new Promise((resolve) => execFile(cmd, args, { timeout: 8000, windowsHide: true }, (e, out) => resolve(e ? '' : String(out))));
}

export async function detectHardware() {
  const ramGb = Math.round(os.totalmem() / 2 ** 30);
  // nvidia-smi gives real VRAM; CIM is the fallback (its AdapterRAM caps at 4 GB, so it only names the card).
  const smi = await run('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits']);
  let gpu = null, vramGb = null;
  if (smi.trim()) {
    const [name, mb] = smi.trim().split('\n')[0].split(',').map((s) => s.trim());
    gpu = name; vramGb = Math.round(Number(mb) / 1024);
  } else {
    const cim = await run('powershell.exe', ['-NoProfile', '-Command', '(Get-CimInstance Win32_VideoController).Name']);
    gpu = cim.split(/\r?\n/).map((s) => s.trim()).find((n) => /nvidia/i.test(n)) || null;
  }
  const nvidia = !!gpu && /nvidia/i.test(gpu);
  const local = nvidia && (vramGb === null ? ramGb >= 16 : vramGb >= 6);
  return { gpu, vramGb, ramGb, suggest: local ? 'ollama' : 'gemini', model: local && vramGb !== null && vramGb < 8 ? 'qwen2.5:3b' : 'qwen2.5:7b' };
}
