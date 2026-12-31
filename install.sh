#!/bin/sh
# throne's installer.
#
#   curl -fsSL https://raw.githubusercontent.com/execution-associates/throne/main/install.sh | sh
#
# On Ubuntu or Debian it takes a fresh machine to a running throne: the packages
# it lacks, a checkout of the newest release in ~/.local/share/throne-source,
# and from there an Alchemy deploy (infra/install.ts), which sets up herdr-core,
# a Postgres, and throne as a systemd service. The Postgres runs in Docker when the
# machine has that and not isb, else in isb, installed when missing. Run again, it updates.
# THRONE_DATABASE_URL set to a Postgres of yours is used, and none is made.
# As root it installs for the user who ran sudo, else for a user `throne` it makes.
#
# On a Mac, with --program, or where throne was already installed that way, it
# installs the program alone: throne and the Claude Code mod in
# THRONE_INSTALL_DIR (default ~/.local/share/throne), with throne, throne-ask and
# throne-ask-wait linked into THRONE_BIN_DIR (default ~/.local/bin). You then
# need herdr-core (`hc`) and a Postgres; see the README. --service on such a
# machine makes it a service after all.
#
# THRONE_REF names another tag or branch to install, THRONE_REPO_URL another
# repository to take it from. A tag is installed as it was published; a branch is
# built on the machine, which takes a few minutes and about 2 GB of free memory.
set -eu

REPO="execution-associates/throne"
SUDOERS=/etc/sudoers.d/throne-install

say() { printf 'throne: %s\n' "$*"; }
die() { printf 'throne: %s\n' "$*" >&2; exit 1; }

newest() {
  tag=$(curl -fsSL "https://api.github.com/repos/${REPO}/releases?per_page=1" |
    sed -n 's/.*"tag_name": *"\(v[^"]*\)".*/\1/p' | head -n 1)
  [ -n "$tag" ] || die "could not find the newest release"
}

# A whole version's tag, like v13.5.0, and nothing else: v2-foo is a branch.
is_release() { printf '%s\n' "$1" | grep -Eqx 'v[0-9]+\.[0-9]+\.[0-9]+'; }

program() {
  dir="${THRONE_INSTALL_DIR:-$HOME/.local/share/throne}"
  bin="${THRONE_BIN_DIR:-$HOME/.local/bin}"
  case "$(uname -s)-$(uname -m)" in
    Linux-x86_64 | Linux-amd64) platform=linux-x64 ;;
    Linux-aarch64 | Linux-arm64) platform=linux-arm64 ;;
    Darwin-arm64) platform=darwin-arm64 ;;
    *) die "no release for $(uname -s) $(uname -m)" ;;
  esac
  newest
  version="${tag#v}"
  archive="throne-${version}-${platform}.tar.gz"
  base="https://github.com/${REPO}/releases/download/${tag}"

  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  say "downloading ${archive}"
  curl -fsSL -o "$tmp/$archive" "$base/$archive"
  curl -fsSL -o "$tmp/checksums.txt" "$base/checksums.txt"
  want=$(grep " ${archive}\$" "$tmp/checksums.txt" | cut -d' ' -f1)
  if command -v sha256sum >/dev/null 2>&1; then got=$(sha256sum "$tmp/$archive" | cut -d' ' -f1)
  else got=$(shasum -a 256 "$tmp/$archive" | cut -d' ' -f1); fi
  [ -n "$want" ] && [ "$want" = "$got" ] || die "checksum mismatch for ${archive}"

  tar -C "$tmp" -xzf "$tmp/$archive"
  mkdir -p "$dir" "$bin"
  src="$tmp/throne-${version}-${platform}"
  install -m 755 "$src/throne" "$dir/throne.new" && mv "$dir/throne.new" "$dir/throne"
  rm -f "$dir/throne-chat-relay"
  touch "$dir/.throne-program"
  rm -rf "$dir/mod" && cp -R "$src/mod" "$dir/mod"
  for f in throne throne-ask throne-ask-wait; do
    [ "$f" = throne ] || ln -sf throne "$dir/$f"
    ln -sf "$dir/throne" "$bin/$f"
  done

  say "${version} installed in ${dir} (linked from ${bin})"
  case ":$PATH:" in *":$bin:"*) ;; *) say "add ${bin} to your PATH" ;; esac
}

as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo "$@"; fi; }
# With a session of its own for the user throne runs as, when that is not who runs this.
as_user() { if [ "$(id -un)" = "$user" ]; then "$@"; else sudo -H -u "$user" -- "$@"; fi; }

# The user throne runs as, and their home.
owner() {
  user=$(id -un)
  if [ "$user" = root ]; then
    user="${SUDO_USER:-throne}"
    [ "$user" != root ] || user=throne
  fi
  home=$(getent passwd "$user" | cut -d: -f6)
  [ -n "$home" ] || home="/home/$user"
  source="$home/.local/share/throne-source"
}

# Whether the deploy makes a Postgres, and isb is to be installed to run it: it
# is, unless the machine has isb already, or has Docker, which then does.
lacks_isb() {
  [ -z "${THRONE_DATABASE_URL:-}" ] || return 1
  ! [ -x "$home/.local/bin/isb" ] && ! command -v isb >/dev/null 2>&1 && ! command -v docker >/dev/null 2>&1 &&
    ! grep -qs '^THRONE_ENV_THRONE_DATABASE_URL=.*[^ '\''"]' "$home/.config/throne/deploy.env"
}

# incus' own packages: the ones isb needs are newer than Ubuntu's and Debian's.
incus_packages() {
  suite=$(. /etc/os-release && echo "${VERSION_CODENAME:-}")
  # Asked first: a source apt cannot read would break every later apt-get update.
  curl -fsSIL "https://pkgs.zabbly.com/incus/stable/dists/${suite}/Release" >/dev/null 2>&1 ||
    die "there is no incus to be had for this release (${suite:-unnamed}), which isb would run Postgres on: install Docker and try again, or give your own Postgres in THRONE_DATABASE_URL"
  as_root mkdir -p /etc/apt/keyrings
  curl -fsSL https://pkgs.zabbly.com/key.asc | as_root tee /etc/apt/keyrings/zabbly.asc >/dev/null
  as_root tee /etc/apt/sources.list.d/zabbly-incus-stable.sources >/dev/null <<SOURCES
Enabled: yes
Types: deb
URIs: https://pkgs.zabbly.com/incus/stable
Suites: ${suite}
Components: main
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/zabbly.asc
SOURCES
}

service() {
  [ "$(id -u)" = 0 ] || command -v sudo >/dev/null 2>&1 || die "run this as root, or install sudo"
  say "installing for ${user}, as a service; root's part goes through sudo"

  set --
  command -v sudo >/dev/null 2>&1 || set -- "$@" sudo
  command -v git >/dev/null 2>&1 || set -- "$@" git
  command -v rsync >/dev/null 2>&1 || set -- "$@" rsync
  /sbin/ldconfig -p | grep -q 'libatomic\.so\.1' || set -- "$@" libatomic1
  if ! [ -x /usr/sbin/sshd ]; then
    # Alchemy reaches even its own machine over ssh. A server that is here only
    # for that is not for the network.
    as_root mkdir -p /etc/ssh/sshd_config.d
    printf '%s\n' "# Made by throne's installer, whose deploys reach this machine over ssh." \
      "# Remove this file and restart ssh to let others in too." "ListenAddress 127.0.0.1" |
      as_root tee /etc/ssh/sshd_config.d/10-throne-loopback.conf >/dev/null
    set -- "$@" openssh-server
  fi
  command -v jq >/dev/null 2>&1 || set -- "$@" jq
  # The tap makes its certificates with it.
  command -v openssl >/dev/null 2>&1 || set -- "$@" openssl
  isb=""
  if lacks_isb; then
    isb=install
    command -v skopeo >/dev/null 2>&1 || set -- "$@" skopeo
    if ! command -v incus >/dev/null 2>&1; then
      incus_packages
      set -- "$@" incus
    elif ! as_root incus query /1.0 </dev/null | grep -q '"instance_oci"'; then
      # Not replaced here: it may be running things.
      die "the incus on this machine cannot run container images, which isb needs for Postgres (Ubuntu 24.04's own is too old): upgrade it from https://github.com/zabbly/incus, install Docker, or give your own Postgres in THRONE_DATABASE_URL"
    fi
  fi
  if [ $# -gt 0 ]; then
    say "installing $*"
    as_root apt-get update -qq
    as_root env DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l apt-get -o DPkg::Lock::Timeout=300 install -y -qq "$@" </dev/null >/dev/null
  fi

  getent passwd "$user" >/dev/null || as_root useradd --create-home --shell /bin/bash "$user"
  # Their services (herdr-core) start with the machine, not with a login.
  as_root loginctl enable-linger "$user"

  if [ -n "$isb" ]; then
    # A storage pool and a bridge, where incus has none yet.
    [ -n "$(as_root incus storage list --format csv </dev/null)" ] || as_root incus admin init --auto </dev/null
    # isb works through incus' socket, which is as good as root.
    as_root usermod -aG incus-admin "$user"
  fi

  # The deploy does root's work with `sudo -n`. Where that would ask for a
  # password, it need not until this ends.
  as_root rm -f "$SUDOERS"
  if ! as_user sudo -k -n true 2>/dev/null; then
    trap 'as_root rm -f "$SUDOERS"' EXIT
    trap 'exit 130' INT TERM HUP
    printf '%s ALL=(ALL:ALL) NOPASSWD: ALL\n' "$user" |
      as_root sh -c "umask 337 && cat >$SUDOERS"
  fi

  ref="${THRONE_REF:-}"
  [ -n "$ref" ] || { newest && ref="$tag"; }
  # A release was built already; a branch, whatever its name begins with, is built here.
  if is_release "$ref"; then built=""; else built=yes; fi
  say "fetching ${ref}"
  as_user git init -q "$source"
  as_user git -C "$source" fetch -q --depth 1 "${THRONE_REPO_URL:-https://github.com/${REPO}}" "$ref"
  as_user git -C "$source" checkout -q --force --detach FETCH_HEAD
  as_user test -f "$source/infra/install.ts" ||
    die "${ref} is from before this installer: try again after the next release, or install the program alone (--program)"

  # bash and not sh: scripts/toolchain.sh, which puts the pinned bun on PATH, is bash.
  # The URL goes in on stdin: it may hold a password, and sudo logs its arguments.
  printf '%s\n' "${THRONE_DATABASE_URL:-}" |
    as_user env THRONE_INSTALL_ISB="$isb" THRONE_INSTALL_SOURCE="$built" bash -c \
      'IFS= read -r THRONE_DATABASE_URL && export THRONE_DATABASE_URL && cd "$1" &&
        . scripts/toolchain.sh && exec bun infra/install.ts </dev/null' install "$source"
}

main() {
  mode=""
  for arg in "$@"; do
    case "$arg" in
      --program) mode=program ;;
      --service) mode=service ;;
      *) die "unknown option ${arg}: --program or --service" ;;
    esac
  done
  if [ "$(uname -s)" = Linux ]; then
    owner
    if [ -z "$mode" ] && [ -x "${THRONE_INSTALL_DIR:-$HOME/.local/share/throne}/throne" ] && [ ! -d "$source" ]; then
      say "throne is here as a program you run yourself, so only that is updated (--service makes it a service)"
      mode=program
    fi
    if [ -z "$mode" ] && [ "$home" != "$HOME" ] && [ -x "$home/.local/share/throne/throne" ] && [ ! -d "$source" ]; then
      die "${user} has throne as a program they run themselves: run this as ${user}, without sudo, to update it, or with --service to make it a service"
    fi
    if [ "$mode" != program ]; then
      command -v apt-get >/dev/null 2>&1 && [ -d /run/systemd/system ] ||
        die "installing throne as a service needs Ubuntu or Debian with systemd; --program installs the program alone"
      service
      return
    fi
  elif [ "$mode" = service ]; then
    die "--service needs Linux"
  fi
  program
}

# Last, so nothing runs from a download that was cut short.
main "$@"
