import { mkdirSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"

// Claude probes a recorder by checking it is still alive, then terminates it.
// Exec both times so the same signal also closes the real recording request.
export const micShim = `#!/bin/sh
if [ -n "$HC_TERMINAL_ID" ] && [ -n "$THRONE_MIC_URL" ]; then
  if [ "$#" = 1 ] && [ "$1" = --version ]; then
    printf '%s\\n' 'arecord (throne)'
    exit 0
  fi
  if [ "$1" = -f ] && [ "$2" = S16_LE ] && [ "$3" = -r ] && [ "$4" = 16000 ] &&
     [ "$5" = -c ] && [ "$6" = 1 ] && [ "$7" = -t ] && [ "$8" = raw ]; then
    if [ "$#" = 9 ] && [ "$9" = /dev/null ]; then exec sleep 5; fi
    if [ "$#" = 10 ] && [ "$9" = -q ] && [ "\${10}" = - ]; then
      exec curl -q -sfN --noproxy '*' -H 'X-Throne-Mic: 1' -G --data-urlencode "t=$HC_TERMINAL_ID" "$THRONE_MIC_URL"
    fi
  fi
fi
set -f
IFS=:
for dir in $PATH; do
  file=\${dir:-.}/arecord
  [ -f "$file" ] && [ -x "$file" ] && ! [ "$file" -ef "$0" ] && exec "$file" "$@"
done
printf '%s\\n' 'arecord: no microphone here' >&2
exit 1
`

const write = (file: string, text: string, mode: number) => {
  const tmp = `${file}.${crypto.randomUUID()}`
  writeFileSync(tmp, text, { mode, flag: "wx" })
  renameSync(tmp, file)
}

/** Each replace is whole: another throne of this machine (a dev server) installs the same file. */
export function installMic(home: string): boolean {
  try {
    const root = join(home, ".throne")
    mkdirSync(join(root, "mic/bin"), { recursive: true, mode: 0o700 })
    write(join(root, "mic/bin/arecord"), micShim, 0o700)
    return true
  } catch {
    return false
  }
}
