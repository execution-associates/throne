// throne's systemd units, rendered from deploy/host/*.service.in for the
// account throne runs as and where it is installed.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { inPlaceOfFormer } from "./former-name.ts"
import { supportsUpdateAccount } from "./update-unit.ts"

type Account = { user: string; home: string; uid: number }
type InstallKind = "source" | "service" | "unsupported"

export const installKind = (
  published: boolean,
  account: Account,
  installDir: string,
): InstallKind => {
  if (!published) return "source"
  return installDir === `${account.home}/.local/share/throne` &&
    Number.isInteger(account.uid) &&
    account.uid > 0 &&
    supportsUpdateAccount(account.user, account.home)
    ? "service"
    : "unsupported"
}

/** `units` is the folder of templates infra/src/stage.ts exported from git, not the checkout's. */
export const unit = (
  units: string,
  name: "throne" | "throne-tap" | "throne-llm",
  account: Account,
  installDir: string,
  kind: InstallKind,
): string => {
  const content = inPlaceOfFormer(
    name,
    readFileSync(join(units, `${name}.service.in`), "utf8"),
    "@HOME@",
    `${installDir}/throne`,
  )
    .replaceAll("@HOME@/.local/share/throne/", `${installDir}/`)
    .replaceAll("@USER@", account.user)
    .replaceAll("@HOME@", account.home)
    .replaceAll("@UID@", String(account.uid))
  // Changing either proxy's unit restarts it and interrupts active sessions.
  if (name !== "throne") return content
  const server = content.replace("[Service]", `[Service]\nEnvironment=THRONE_INSTALL_KIND=${kind}`)
  if (kind !== "service") return server
  return server
    .replace("[Unit]", "[Unit]\nStartLimitIntervalSec=0")
    .replace("Restart=on-failure", "Restart=always")
}
