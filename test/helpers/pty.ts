import { spawn } from 'node:child_process';

/** One scripted step: wait until `expect` appears in the output, then type `send`. */
export interface PtyStep {
  expect: string;
  send?: string;
}

/**
 * Run a command in a real pseudo-terminal (via Python's pty module, available on macOS and
 * Linux CI images) and drive it with scripted keystrokes. Returns undefined when python3
 * is unavailable.
 */
export async function runInPty(
  argv: string[],
  steps: PtyStep[],
  opts: { env: NodeJS.ProcessEnv; timeoutMs?: number; stopAt?: string },
): Promise<{ output: string; timedOut: boolean } | undefined> {
  const py = String.raw`
import fcntl, json, os, select, signal, struct, sys, termios, time
cfg = json.loads(sys.argv[1])
pid, fd = os.forkpty()
if pid == 0:
    # A fresh pty is 0x0; give it a real size so prompt UIs lay out as in a normal terminal.
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
    os.execvpe(cfg["argv"][0], cfg["argv"], cfg["env"])
out = b""
deadline = time.time() + cfg["timeout"]
steps = cfg["steps"]
i = 0
def pump(t):
    global out
    r, _, _ = select.select([fd], [], [], t)
    if r:
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            return False
        if not chunk:
            return False
        out += chunk
    return True
alive = True
while time.time() < deadline and alive:
    if i < len(steps) and steps[i]["expect"].encode() in out:
        out_mark = len(out)
        if steps[i].get("send") is not None:
            time.sleep(0.15)
            os.write(fd, steps[i]["send"].encode())
        steps[i]["expect"] = "\x00never\x00"  # consume
        i += 1
        continue
    if i >= len(steps) and cfg.get("stopAt") and cfg["stopAt"].encode() in out:
        break
    alive = pump(0.1)
    try:
        wpid, _ = os.waitpid(pid, os.WNOHANG)
        if wpid:
            while pump(0.05): pass
            alive = False
    except ChildProcessError:
        alive = False
timed_out = time.time() >= deadline
try: os.kill(pid, signal.SIGTERM)
except ProcessLookupError: pass
sys.stdout.write(json.dumps({"output": out.decode(errors="replace"), "timedOut": timed_out}))
`;
  const cfg = {
    argv,
    env: Object.fromEntries(Object.entries(opts.env).filter(([, v]) => v !== undefined)),
    steps,
    timeout: (opts.timeoutMs ?? 20_000) / 1000,
    stopAt: opts.stopAt,
  };
  const r = await runAsync('python3', ['-I', '-c', py, JSON.stringify(cfg)], { timeoutMs: (opts.timeoutMs ?? 20_000) + 10_000 });
  if (r.error) {
    if ((r.error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw r.error;
  }
  if (r.status !== 0) throw new Error(`pty runner failed: ${r.stderr}`);
  const res = JSON.parse(r.stdout) as { output: string; timedOut: boolean };
  // Strip ANSI escapes so assertions read like what the user sees.
  return { output: res.output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, ''), timedOut: res.timedOut };
}

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

/**
 * Async replacement for spawnSync: tests that serve the fake API from this process must not
 * block its event loop while the child talks to it.
 */
export function runAsync(
  cmd: string,
  args: string[],
  o: { env?: NodeJS.ProcessEnv; input?: string; timeoutMs?: number } = {},
): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { env: o.env ?? process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), o.timeoutMs ?? 30_000);
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ status: null, stdout, stderr, error });
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
    child.stdin.end(o.input ?? '');
  });
}
