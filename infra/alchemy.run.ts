// throne's deployment, whole, as one Alchemy program with a target per stage
// (THRONE_TARGET, set by the tool that runs it; infra/src/stage.ts stages and
// runs it on the host, from a copy of this folder with its packages installed
// from bun.lock, frozen, no install scripts, never in a sandbox, which can
// write this checkout):
//
// - host (infra/host.ts, infra/deploy.ts; stage ALCHEMY_STAGE, prod): the
//   machine throne runs on and what is in front of it, below.
// - sandbox (infra/sandbox.ts): this checkout's isb sandbox, readied for its
//   installs, checks, tests and builds (src/IsbSandbox.ts).
// - mac, ios (infra/release.ts): the Mac app on throne's GitHub release, and
//   the iPhone app on TestFlight, built on the Mac over ssh (src/release/).
//
// The host target. Everything specific to one install (the machine, the
// domain, the Cloudflare zone and tunnel, /etc/throne.env's lines) comes from
// deploy.env (deploy.env.example lists it).
//
// - The machine, over ssh (@execution-associates/alchemy-host): throne's
//   binaries and mod in THRONE_INSTALL_DIR, built beforehand into dist/ by
//   infra/deploy.ts; /etc/throne.env; throne.service, throne-tap.service and
//   throne-llm.service, each restarted only when what it runs changed.
// - Database: throne's Postgres. The one THRONE_ENV_THRONE_DATABASE_URL names,
//   anywhere, when deploy.env gives it; otherwise one made on the host, in isb
//   or in Docker, and adopted when it exists (src/database.ts).
// - Cloudflare, when THRONE_DOMAIN is set: the hostname's CNAME to your tunnel and the Access
//   application in front of it, adopted when they exist and never recreated.
//   The tunnel's ingress (hostname to throne's Access listener) is the
//   tunnel's own config and is not managed here.
// - A scoped account token for throne's own use (Access apps and policies),
//   written into /etc/throne.env.
//
// THRONE_INFRA_TOKEN=0 leaves the runtime token out, for deploying with
// credentials that cannot create API tokens. Everything in Cloudflare is
// protected: a plan that would delete or replace one of them, including by
// leaving it out once it is in the state, fails instead.
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import * as Cloudflare from "@alchemy.run/cloudflare"
import * as Host from "@execution-associates/alchemy-host"
import * as Alchemy from "alchemy"
import { adopt } from "alchemy/AdoptPolicy"
import * as RemovalPolicy from "alchemy/RemovalPolicy"
import * as Output from "alchemy/Output"
import { passphraseEncryption } from "alchemy/State/PassphraseEncryption"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Redacted from "effect/Redacted"
import { guardReadOnly } from "./src/readonly.ts"
import { chooseDatabase } from "./src/database.ts"
import { DockerDatabase } from "./src/DockerDatabase.ts"
import { installHerdrCore } from "./src/herdr-core.ts"
import { IsbDatabase } from "./src/IsbDatabase.ts"
import * as Throne from "./src/providers.ts"
import { updateFiles } from "./src/update-unit.ts"
import { account, envLines, host, installDir, optional, required } from "./src/settings.ts"
import { unit } from "./src/units.ts"
import { programs, type Target } from "./src/targets.ts"
import { formerLinks } from "./src/former-name.ts"

if (process.env.THRONE_INFRA_READONLY === "1") guardReadOnly()

const target = (process.env.THRONE_TARGET ?? "host") as Target
/** The checkout being deployed: its dist/ (built by infra/deploy.ts), mod/, scripts/ and units. */
const source = resolve(required("THRONE_SOURCE"))
const withToken = process.env.THRONE_INFRA_TOKEN !== "0"
const sha = (...paths: string[]) => {
  const hash = createHash("sha256")
  for (const path of paths) hash.update(readFileSync(join(source, path)))
  return hash.digest("hex")
}

/**
 * Throne's Postgres: yours, or one made on the host (src/database.ts).
 * infra/host.ts has asked the host what runs it, and sets THRONE_DB_RUNTIME.
 */
const DATABASE = target === "host" ? chooseDatabase(process.env) : undefined

/**
 * Whether Cloudflare is part of this install: it is when deploy.env gives the
 * hostname throne is served on. Without it throne answers on loopback only.
 */
const PUBLIC = target === "host" && optional("THRONE_DOMAIN") !== undefined
const publicSetting = (name: string): string => (PUBLIC ? required(name) : "")

/** The hostname throne is served on, such as throne.example.com. */
const DOMAIN = publicSetting("THRONE_DOMAIN")
const ZONE_ID = publicSetting("CLOUDFLARE_ZONE_ID")
/** The Cloudflare tunnel that reaches the host throne runs on. */
const TUNNEL_ID = publicSetting("CLOUDFLARE_TUNNEL_ID")
/** An Access application that already guards DOMAIN, adopted rather than made. */
const ACCESS_APP_ID = optional("THRONE_ACCESS_APP_ID")
/** Who may sign in as throne's admin. Required for a new application; for an adopted one, set to manage its policy. */
const ADMIN_EMAILS = (optional("THRONE_ADMIN_EMAILS") ?? "")
  .split(",")
  .map((one) => one.trim())
  .filter((one) => one !== "")
if (PUBLIC && ACCESS_APP_ID === undefined && ADMIN_EMAILS.length === 0) {
  throw new Error(
    "THRONE_ADMIN_EMAILS is not set: a new Access application needs someone it admits",
  )
}
// Cloudflare's "Access: Apps and Policies Write" permission group at account
// scope, the same id in every account. The name alone resolves to the
// zone-scoped group of the same name.
const ACCESS_APPS_AND_POLICIES_WRITE = "1e13c5124ca64b72b1969a67e8829049"

const cloudflare = Effect.gen(function* () {
  const { accountId } = yield* yield* Cloudflare.CloudflareEnvironment
  const tunnel = Cloudflare.Tunnel.Tunnel.lookup({ tunnelId: TUNNEL_ID })

  const hostname = yield* Cloudflare.DNS.Record("LassoHostname", {
    zoneId: ZONE_ID,
    name: DOMAIN,
    type: "CNAME",
    content: `${TUNNEL_ID}.cfargotunnel.com`,
    proxied: true,
    ttl: 1,
    comment: optional("THRONE_DNS_COMMENT") ?? "throne, through its Cloudflare tunnel",
  }).pipe(adopt(true), RemovalPolicy.protect())

  // Only what identifies the app is declared; every setting left out (OAuth,
  // session length, cookies, and its policies unless THRONE_ADMIN_EMAILS is
  // set) keeps its live value. Whoever it admits is throne's admin.
  const admin = yield* Cloudflare.Access.Application("LassoAdmin", {
    ...(ACCESS_APP_ID === undefined ? {} : { applicationId: ACCESS_APP_ID }),
    type: "self_hosted",
    name: optional("THRONE_ACCESS_APP_NAME") ?? "Throne",
    domain: DOMAIN,
    ...(ADMIN_EMAILS.length === 0
      ? {}
      : {
          policies: [
            {
              name: "Throne admin",
              decision: "allow" as const,
              include: ADMIN_EMAILS.map((email) => ({ email })),
            },
          ],
        }),
  }).pipe(RemovalPolicy.protect())

  const runtimeToken = withToken
    ? yield* Cloudflare.ApiToken.AccountApiToken("LassoRuntimeToken", {
        name:
          optional("THRONE_RUNTIME_TOKEN_NAME") ??
          `throne runtime for ${DOMAIN} (Access apps and policies)`,
        accountId,
        policies: [
          {
            effect: "allow",
            permissionGroups: [{ id: ACCESS_APPS_AND_POLICIES_WRITE }],
            resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
          },
        ],
      }).pipe(RemovalPolicy.protect())
    : undefined

  return { accountId, tunnel, hostname, admin, runtimeToken }
})

/** throne on its machine: binaries, mod, env, units. */
const machine = (runtime?: {
  token: Output.Output<Redacted.Redacted<string>>
  accountId: string
}) =>
  Effect.gen(function* () {
    const user = { root: false, owner: account.user, group: account.user } as const
    const managed =
      optional("THRONE_PUBLISHED_INSTALL") === "1" &&
      installDir === `${account.home}/.local/share/throne` &&
      account.uid !== 0
    if (managed) {
      const triggers = []
      for (const { id, ...props } of updateFiles(account.user, account.home)) {
        const file = yield* Host.File(`Update${id}`, {
          host,
          ...props,
          root: true,
          owner: "root",
          group: "root",
        }).pipe(adopt(true))
        triggers.push(file.sha256)
      }
      yield* Host.Command("LoadUpdateUnit", {
        host,
        run: "sudo -n /usr/sbin/visudo -cf /etc/sudoers.d/throne-update && sudo -n /usr/bin/systemctl daemon-reload && sudo -n /usr/bin/systemctl enable throne-update.service",
        triggers,
      })
    }
    // What a deploy installs is a deploy's to replace: these take over what is
    // there (infra/host.ts refuses to put an older throne over a newer one).
    const bin = (name: string, from: string) =>
      Host.File(`Bin-${name}`, {
        host,
        path: `${installDir}/${name}`,
        source: join(source, from),
        mode: "0755",
        ...user,
      }).pipe(adopt(true))
    const throne = yield* bin("throne", "dist/throne")
    // The mod throne hands Claude Code (THRONE_MOD_DIR names it).
    const mod = yield* Host.Directory("ThroneMod", {
      host,
      path: `${installDir}/mod`,
      source: join(source, "mod"),
      exclude: [".claude-plugin/types"],
      ...user,
    }).pipe(adopt(true))
    // On the PATH, as install.sh links them: throne-ask and throne-ask-wait are
    // throne, which runs as the command a link is named for.
    yield* Host.Command("ThronePathLinks", {
      host,
      run: ["throne", "throne-ask", "throne-ask-wait"]
        .map(
          (name) =>
            `ln -sf ${Host.quote(`${installDir}/throne`)} ${Host.quote(`${account.home}/.local/bin/${name}`)}`,
        )
        .join(" && ")
        .replace(/^/, `mkdir -p ${Host.quote(`${account.home}/.local/bin`)} && `)
        .concat(
          "\n",
          formerLinks(Host.quote(`${account.home}/.local/bin`), Host.quote(`${installDir}/throne`)),
        ),
      triggers: [installDir],
    })

    // herdr-core, on a machine that had none (src/herdr-core.ts); one that is
    // there already is not this deploy's.
    if (optional("THRONE_HERDR_CORE") === "install") {
      const core = yield* Host.Command("HerdrCore", { host, run: installHerdrCore })
      yield* Host.SystemdUnit("Unit-hc", {
        host,
        name: "hc.service",
        scope: "user",
        content: readFileSync(join(required("THRONE_UNITS"), "hc.service.in"), "utf8"),
        // Its value never changes: it orders the unit after the binary.
        restartOn: [core.sha256],
      })
    }

    // The env file waits on the database (its url) and on the runtime token, so
    // a database that is refused changes nothing after it.
    const database =
      DATABASE?.kind !== "managed"
        ? undefined
        : DATABASE.runtime === "docker"
          ? yield* DockerDatabase("DockerDatabase", { host, ...DATABASE.settings })
          : yield* IsbDatabase("Database", { host, ...DATABASE.settings })
    const yours = DATABASE?.kind === "yours" ? DATABASE.url : undefined
    // The lines, for the stack's output and to fail at plan on a missing one; the
    // values the deploy makes (the url, the token) stand in by name.
    const env = envLines({
      THRONE_DATABASE_URL: "-",
      ...(runtime ? { THRONE_CLOUDFLARE_API_TOKEN: "-", THRONE_CLOUDFLARE_ACCOUNT_ID: "-" } : {}),
    })
    const content = Output.map(
      Output.all(
        database ? database.url : Output.literal(yours),
        runtime ? runtime.token : Output.literal(undefined),
      ),
      ([url, token]: [string | undefined, Redacted.Redacted<string> | undefined]) =>
        envLines({
          ...(url ? { THRONE_DATABASE_URL: url } : {}),
          ...(token && runtime
            ? {
                THRONE_CLOUDFLARE_API_TOKEN: Redacted.value(token),
                THRONE_CLOUDFLARE_ACCOUNT_ID: runtime.accountId,
              }
            : {}),
        }).content,
    )
    const envFile = yield* Host.File("ThroneEnv", {
      host,
      path: "/etc/throne.env",
      content,
      mode: "0640",
      root: true,
      owner: "root",
      group: account.user,
    })

    const service = (name: "throne" | "throne-tap" | "throne-llm", restartOn: Array<unknown>) =>
      Host.SystemdUnit(`Unit-${name}`, {
        host,
        name: `${name}.service`,
        content: unit(required("THRONE_UNITS"), name)
          .replace(
            "[Service]",
            `[Service]\nEnvironment=THRONE_INSTALL_KIND=${managed ? "service" : "source"}`,
          )
          .replace("[Unit]", managed ? "[Unit]\nStartLimitIntervalSec=0" : "[Unit]")
          .replace("Restart=on-failure", managed ? "Restart=always" : "Restart=on-failure"),
        restartOn: restartOn as Array<string>,
      }).pipe(adopt(true))
    yield* service("throne", [throne.sha256, mod.tree, envFile.sha256])
    // The tap and the gateway run the same binary, installed first (its path,
    // which never changes, orders them after it without restarting them).
    // The tap carries every running agent's traffic: restarted only when its own code changed.
    yield* service("throne-tap", [
      throne.path,
      sha(
        "packages/server/src/tap.ts",
        "packages/server/src/tap-proxy.ts",
        "packages/server/src/mask-book.ts",
      ),
    ])
    // A release has no bundle of the gateway's to compare: its whole binary stands in.
    const gateway = existsSync(join(source, "dist/llm-service.js"))
      ? sha("dist/llm-service.js")
      : throne.sha256
    // The model gateway: only when what it runs (its bundle) or its environment changed.
    yield* service("throne-llm", [throne.path, gateway, envFile.sha256])

    return { throne: throne.sha256, mod: mod.tree, env: env.keys }
  })

export default target === "host"
  ? Alchemy.Stack(
      "LassoNext",
      {
        providers: Layer.mergeAll(Cloudflare.providers(), Throne.providers(), Host.providers()),
        // Local state, in the host-only copy infra/src/stage.ts runs this from,
        // its secrets (the env file's content) encrypted with ALCHEMY_STATE_PASSPHRASE.
        state: Alchemy.localState().pipe(Layer.provide(passphraseEncryption()), Layer.orDie),
      },
      Effect.gen(function* () {
        const cf = PUBLIC ? yield* cloudflare : undefined

        const host = yield* machine(
          cf?.runtimeToken ? { token: cf.runtimeToken.value, accountId: cf.accountId } : undefined,
        )

        return {
          throne: host.throne,
          env: host.env,
          ...(DATABASE?.kind === "managed"
            ? {
                database:
                  DATABASE.runtime === "docker"
                    ? `Docker container ${DATABASE.settings.name}`
                    : `isb ${DATABASE.settings.org}/${DATABASE.settings.project}/${DATABASE.settings.name}`,
              }
            : {}),
          ...(cf
            ? {
                hostname: cf.hostname.name,
                tunnel: cf.tunnel.tunnelId,
                accessAppId: cf.admin.applicationId,
                accessAud: cf.admin.aud,
              }
            : {}),
          ...(cf?.runtimeToken ? { runtimeTokenId: cf.runtimeToken.tokenId } : {}),
        }
      }),
    )
  : Alchemy.Stack(
      "LassoNext",
      {
        providers: Throne.providers(),
        // Local state, in the target's own folder: nothing secret is in it.
        state: Alchemy.localState().pipe(Layer.orDie),
      },
      programs(target, source),
    )
