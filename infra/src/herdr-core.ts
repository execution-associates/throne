// herdr-core (`hc`), which holds every terminal throne shows: installed on a
// machine that has none when deploy.env says THRONE_HERDR_CORE=install, by its
// own installer. After that it is the machine's: `hc update` updates it.

/** The build this throne is tested with (infra/src/ready.ts installs it in cloud sessions). */
export const HERDR_CORE = {
  version: "0.1.22",
  sha256: "3054ec3992ce80c5715d721caa9dcefa6056721d15dc113f4750afce763ba5df",
}

/** On the host, as throne's user. The folder is where hc.service writes its log. */
export const installHerdrCore = `set -e
mkdir -p "$HOME/.local/state/herdr-core/default"
[ -x "$HOME/.local/bin/herdr-core" ] ||
  { curl -fsSL https://releases.herdr.dev/core/install.sh || echo 'exit 1'; } | HC_VERSION=${HERDR_CORE.version} sh`
