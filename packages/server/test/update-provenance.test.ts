import { test, expect } from "bun:test"
import { createHash } from "node:crypto"
import { matchesManifest, releasePolicy } from "../src/update-provenance.ts"

test("the issuer, exact workflow, tag and GitHub-hosted runner are required together", () => {
  const policy = releasePolicy("v1.2.3")
  const repo = "https://github.com/execution-associates/throne"
  const identity = `${repo}/.github/workflows/release.yml@refs/tags/v1.2.3`
  expect(policy.certificateIssuer).toBe("https://token.actions.githubusercontent.com")
  expect(policy.certificateOIDs).toEqual({
    "1.3.6.1.4.1.57264.1.11": "github-hosted",
    "1.3.6.1.4.1.57264.1.12": repo,
    "1.3.6.1.4.1.57264.1.14": "refs/tags/v1.2.3",
    "1.3.6.1.4.1.57264.1.18": identity,
  })
  const match = new RegExp(policy.certificateIdentityURI!)
  expect(match.test(identity)).toBe(true)
  for (const bad of [
    identity + "4",
    identity.replace("release.yml", "releaseXyml"),
    identity.replace("throne/", "other/"),
    identity.replace("v1.2.3", "v1x2x3"),
  ])
    expect(match.test(bad)).toBe(false)
})
test("only the signed checksum manifest binds the downloaded bytes", () => {
  const bytes = Buffer.from("manifest")
  const subject = {
    name: "checksums.txt",
    digest: { sha256: createHash("sha256").update(bytes).digest("hex") },
  }
  const envelope = (extra: object = {}) => ({
    payloadType: "application/vnd.in-toto+json",
    payload: Buffer.from(
      JSON.stringify({
        _type: "https://in-toto.io/Statement/v1",
        predicateType: "https://slsa.dev/provenance/v1",
        subject: [subject],
        ...extra,
      }),
    ).toString("base64"),
  })
  expect(matchesManifest(envelope(), bytes)).toBe(true)
  expect(matchesManifest(envelope(), Buffer.from("changed"))).toBe(false)
  for (const extra of [
    { predicateType: "invalid" },
    { _type: "invalid" },
    { subject: [subject, subject] },
    { subject: [{ ...subject, name: "other" }] },
  ])
    expect(matchesManifest(envelope(extra), bytes)).toBe(false)
})
