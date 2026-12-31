// Run on the work side of sudo. A supervisor cannot rely on sudo forwarding
// signals or sharing its process group. It owns a separate group for the
// program and keeps reading control lines even when the program ignores stdin.
export async function superviseWork() {
  let child: Bun.Subprocess<"pipe", "inherit", "inherit"> | undefined
  const signal = (name: "SIGTERM" | "SIGKILL") => {
    if (!child) return
    try {
      process.kill(-child.pid, name)
    } catch {
      /* Already gone. */
    }
  }
  const finish = (code: number) => {
    signal("SIGKILL")
    process.exit(code)
  }
  try {
    for await (const line of console) {
      if (!child) {
        const { argv, cwd, env, stdio } = JSON.parse(line)
        child = Bun.spawn(argv, {
          cwd,
          env: { ...process.env, ...env },
          stdin: "pipe",
          stdout: "inherit",
          stderr: "inherit",
          detached: true,
        })
        if (!stdio) child.stdin.end()
        void child.exited.then(finish)
      } else if (line === "SIGTERM" || line === "SIGKILL") {
        signal(line)
      } else {
        try {
          child.stdin.write(line + "\n")
          void child.stdin.flush()
        } catch {
          /* Closing MCP input does not end supervision. */
        }
      }
    }
  } finally {
    signal("SIGKILL")
  }
  if (child) await child.exited
}
if (import.meta.main) await superviseWork()
