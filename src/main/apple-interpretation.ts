import { execFile } from 'node:child_process';
import path from 'node:path';
import type { AIProvider, AIProviderReply } from '../assistant/on-device-interpretation';

const kinds = new Set(['schedule', 'contextual-schedule', 'timer', 'edit', 'unsupported', 'chat', 'unclear']);

export function appleInterpretation(resources?: string): AIProvider {
  const executable = resources ? path.join(resources, '../Helpers/JarvisInterpretation') :
    path.join(__dirname, '../../native/JarvisInterpretation');
  const run = (args: string[], signal: AbortSignal, text = ''): Promise<string> => new Promise((resolve, reject) => {
    if (process.platform !== 'darwin' || process.arch !== 'arm64') { resolve('unavailable'); return; }
    const child = execFile(executable, args, { signal, killSignal: 'SIGKILL', maxBuffer: 8192 },
      (error, output) => error ? reject(error) : resolve(output.trim()));
    child.stdin?.on('error', () => {}); // A helper that exits early can close its input first.
    child.stdin?.end(text);
  });
  return {
    async available(signal) { try { return await run(['--available'], signal) === 'available'; } catch { return false; } },
    async interpret(text, signal): Promise<AIProviderReply> {
      let output: string;
      try { output = await run([], signal, text); }
      catch (error) {
        return { status: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'unavailable' : 'error' };
      }
      if (output === 'unavailable' || output === 'filtered' || output === 'error') return { status: output };
      try {
        const value = JSON.parse(output);
        if (value && kinds.has(value.kind) && typeof value.normalized === 'string' && typeof value.ask === 'string')
          return { status: 'ok', kind: value.kind, normalized: value.normalized, ask: value.ask };
      } catch { /* A malformed reply falls back to the rule response. */ }
      return { status: 'error' };
    },
  };
}
