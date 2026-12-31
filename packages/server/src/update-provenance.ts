import type { Bundle, VerifyOptions } from "sigstore"
import { createHash } from "node:crypto"

const repository = "https://github.com/execution-associates/throne"
const issuer = "https://token.actions.githubusercontent.com"
const problem =
  "Throne cannot verify releases. Allow access to tuf-repo-cdn.sigstore.dev, check the machine’s clock and try Check now."

/** Sigstore treats certificateIdentityURI as a pattern. Match the whole URI.
 * Fulcio extensions bind the runner, source, ref and build configuration too. */
export function releasePolicy(tag: string): VerifyOptions {
  const ref = `refs/tags/${tag}`
  const identity = `${repository}/.github/workflows/release.yml@${ref}`
  return {
    certificateIssuer: issuer,
    certificateIdentityURI: `^${identity.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
    certificateOIDs: {
      "1.3.6.1.4.1.57264.1.11": "github-hosted",
      "1.3.6.1.4.1.57264.1.12": repository,
      "1.3.6.1.4.1.57264.1.14": ref,
      "1.3.6.1.4.1.57264.1.18": identity,
    },
  }
}

// Constructing a verifier refreshes the signed TUF metadata and checks the
// trusted root target. Share only the readiness probe, never an install verdict.
let probe: Promise<string | null> | undefined
let until = 0
export function verificationProblem(refresh = false): Promise<string | null> {
  if (probe && (!until || (!refresh && Date.now() < until))) return probe
  until = 0
  probe = import("sigstore")
    .then(({ createVerifier }) => createVerifier({ retry: 0, timeout: 4000 }))
    .then(
      () => {
        until = Date.now() + 3600000
        return null
      },
      () => {
        until = Date.now() + 60000
        return problem
      },
    )
  return probe
}

/** DSSE signatures cover the in-toto statement. Bind its subject to the exact
 * downloaded bytes separately. A signature on an unrelated artifact is useless. */
export function matchesManifest(
  envelope: { payloadType?: string; payload?: string },
  manifest: Buffer,
) {
  if (envelope?.payloadType !== "application/vnd.in-toto+json" || !envelope.payload) return false
  const statement = JSON.parse(Buffer.from(envelope.payload, "base64").toString("utf8"))
  return (
    statement._type === "https://in-toto.io/Statement/v1" &&
    statement.predicateType === "https://slsa.dev/provenance/v1" &&
    Array.isArray(statement.subject) &&
    statement.subject.length === 1 &&
    ["checksums.txt", "out/checksums.txt"].includes(statement.subject[0]?.name) &&
    statement.subject[0].digest?.sha256 === createHash("sha256").update(manifest).digest("hex")
  )
}

export async function verifyRelease(manifest: Buffer, proof: string, tag: string) {
  try {
    const { verify } = await import("sigstore")
    const bundle = JSON.parse(proof) as Bundle & {
      dsseEnvelope: { payloadType: string; payload: string }
    }
    await verify(bundle, releasePolicy(tag))
    if (matchesManifest(bundle.dsseEnvelope, manifest)) return
  } catch {
    /* Never pass remote errors back to Settings. */
  }
  throw new Error("Throne could not verify the release. Nothing was installed.")
}
