import type { Bundle, VerifyOptions } from "sigstore"
import { createHash, X509Certificate } from "node:crypto"

const repository = "https://github.com/execution-associates/throne"
const issuer = "https://token.actions.githubusercontent.com"
const problem =
  "Throne cannot verify releases. Allow access to tuf-repo-cdn.sigstore.dev, check the machine’s clock and try turning automatic updates on again."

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

// Sigstore refreshes TUF metadata only when enabling automatic updates or verifying an install.
export async function verificationProblem(): Promise<string | null> {
  try {
    const { createVerifier } = await import("sigstore")
    await createVerifier({ retry: 0, timeout: 4000 })
    return null
  } catch {
    return problem
  }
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

/** When a verified release was signed: its certificate was made for that one signing. GitHub's own
 * date says less, since the files of an old release can be replaced. A proof that names two
 * certificates is refused: sigstore checks one of them, and the other could carry any date. */
export function signedAt(bundle: unknown) {
  const material = (
    bundle as {
      verificationMaterial?: {
        certificate?: { rawBytes?: string }
        x509CertificateChain?: { certificates?: { rawBytes?: string }[] }
      }
    }
  ).verificationMaterial
  const { certificate, x509CertificateChain: chain } = material ?? {}
  if (certificate !== undefined && chain !== undefined) throw new Error("Two certificates.")
  const raw = certificate?.rawBytes ?? chain?.certificates?.[0]?.rawBytes
  const at = Date.parse(new X509Certificate(Buffer.from(raw ?? "", "base64")).validFrom)
  if (!Number.isFinite(at)) throw new Error("No signing time.")
  return at
}

export class TrustUnavailable extends Error {}
/** Answers when it was signed. */
export async function verifyRelease(manifest: Buffer, proof: string, tag: string) {
  try {
    const { verify } = await import("sigstore")
    const bundle = JSON.parse(proof) as Bundle & {
      dsseEnvelope: { payloadType: string; payload: string }
    }
    await verify(bundle, releasePolicy(tag))
    if (matchesManifest(bundle.dsseEnvelope, manifest)) return signedAt(bundle)
  } catch (error) {
    if (error instanceof Error && "code" in error && String(error.code).startsWith("TUF_"))
      throw new TrustUnavailable(problem)
    /* Never pass remote errors back to Settings. */
  }
  throw new Error("Throne could not verify the release. Nothing was installed.")
}
