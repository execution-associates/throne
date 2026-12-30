# What a job's programs run in on a cloud machine (src/box/box.ts): Debian with what jobs commonly need.
# Everything is pinned, the packages by the day of Debian's archive. What is in it, and under which
# licences, is in docs/containers.md. scripts/container.sh builds it, where there is a Docker.
FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979

ARG DEBIAN=20261222T000000Z
ARG NODE=24.24.0
ARG NODE_SHA256=e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17
ARG UV=0.14.0
ARG UV_SHA256=5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9

# The archive of a day has the lists it had then, which are out of date by now. Its packages are signed
# all the same, and are asked for by HTTP until there are certificates.
RUN rm -f /etc/apt/sources.list.d/* \
 && printf '%s\n' \
      "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/$DEBIAN trixie main" \
      "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/$DEBIAN trixie-updates main" \
      "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian-security/$DEBIAN trixie-security main" \
      > /etc/apt/sources.list \
 && apt-get -o Acquire::Retries=5 update -qq \
 && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=5 install -y -qq --no-install-recommends \
      bash bzip2 ca-certificates coreutils curl diffutils dnsutils ffmpeg file findutils gawk git gnupg \
      gzip imagemagick iproute2 jq less openssl patch poppler-utils procps python3 python3-venv ripgrep rsync sed \
      sqlite3 tar tini tree tzdata unzip util-linux wget xz-utils zip zstd \
 && curl -fsSLo /tmp/node.tar.xz "https://nodejs.org/dist/v$NODE/node-v$NODE-linux-x64.tar.xz" \
 && echo "$NODE_SHA256  /tmp/node.tar.xz" | sha256sum -c --quiet \
 && tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1 --no-same-owner \
      --exclude='*/include' --exclude='*/share/doc' --exclude='*/CHANGELOG.md' --exclude='*/README.md' \
 && mkdir -p /usr/share/doc/node && mv /usr/local/LICENSE /usr/share/doc/node/copyright \
 && curl -fsSLo /tmp/uv.tar.gz "https://github.com/astral-sh/uv/releases/download/$UV/uv-x86_64-unknown-linux-gnu.tar.gz" \
 && echo "$UV_SHA256  /tmp/uv.tar.gz" | sha256sum -c --quiet \
 && tar -xzf /tmp/uv.tar.gz -C /usr/local/bin --strip-components=1 --no-same-owner \
 && dpkg-query -W -f '${Package} ${Version}\n' > /usr/share/doc/packages.txt \
 && printf 'node %s\nuv %s\n' "$NODE" "$UV" >> /usr/share/doc/packages.txt \
 && printf '%s\n' 'deb https://deb.debian.org/debian trixie main' \
      'deb https://deb.debian.org/debian trixie-updates main' \
      'deb https://deb.debian.org/debian-security trixie-security main' > /etc/apt/sources.list \
 && rm -rf /tmp/* /var/lib/apt/lists/* /var/cache/apt/* /var/cache/ldconfig /var/log/* \
 && mkdir -p /work

COPY begin program /usr/local/lib/throne/
WORKDIR /work
ENTRYPOINT ["/usr/local/lib/throne/begin"]
