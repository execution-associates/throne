import { test, expect } from "bun:test"
import { createHash } from "node:crypto"
import { matchesManifest, releasePolicy, signedAt } from "../src/update-provenance.ts"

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
test("a release is as old as the certificate that signed it", () => {
  // v13.24.0's own, from its published proof
  const rawBytes =
    "MIIHPDCCBsOgAwIBAgIUUUL0G/8e2T+XWFFNtOQJrO7/NLIwCgYIKoZIzj0EAwMwNzEVMBMGA1UEChMMc2lnc3RvcmUuZGV2MR4wHAYDVQQDExVzaWdzdG9yZS1pbnRlcm1lZGlhdGUwHhcNMjYxMjMxMjEzMzQ4WhcNMjYxMjMxMjE0MzQ4WjAAMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEWrlSHzaiLS5li6tEoVIQp++tfxIVvfSfJKE5TWmz8c+M1/OCvkRtRA03GATl54gjF1/9zEpdfLaziRC4w+1L+6OCBeIwggXeMA4GA1UdDwEB/wQEAwIHgDATBgNVHSUEDDAKBggrBgEFBQcDAzAfBgNVHSMEGDAWgBTf0+nPViQRlvmo2OkoVaLGLhhkPzBtBgNVHREBAf8EYzBhhl9odHRwczovL2dpdGh1Yi5jb20vZXhlY3V0aW9uLWFzc29jaWF0ZXMvdGhyb25lLy5naXRodWIvd29ya2Zsb3dzL3JlbGVhc2UueW1sQHJlZnMvdGFncy92MTMuMjQuMDA5BgorBgEEAYO/MAEBBCtodHRwczovL3Rva2VuLmFjdGlvbnMuZ2l0aHVidXNlcmNvbnRlbnQuY29tMBIGCisGAQQBg78wAQIEBHB1c2gwNgYKKwYBBAGDvzABAwQoNzgyNWM5NGNmYjA0YzIyMDVlMGVjYjUzMWM1NDQzZTQ2YjU5ZTliYjAVBgorBgEEAYO/MAEEBAdyZWxlYXNlMCkGCisGAQQBg78wAQUEG2V4ZWN1dGlvbi1hc3NvY2lhdGVzL3Rocm9uZTAgBgorBgEEAYO/MAEGBBJyZWZzL3RhZ3MvdjEzLjI0LjAwOwYKKwYBBAGDvzABCAQtDCtodHRwczovL3Rva2VuLmFjdGlvbnMuZ2l0aHVidXNlcmNvbnRlbnQuY29tMG8GCisGAQQBg78wAQkEYQxfaHR0cHM6Ly9naXRodWIuY29tL2V4ZWN1dGlvbi1hc3NvY2lhdGVzL3Rocm9uZS8uZ2l0aHViL3dvcmtmbG93cy9yZWxlYXNlLnltbEByZWZzL3RhZ3MvdjEzLjI0LjAwOAYKKwYBBAGDvzABCgQqDCg3ODI1Yzk0Y2ZiMDRjMjIwNWUwZWNiNTMxYzU0NDNlNDZiNTllOWJiMB0GCisGAQQBg78wAQsEDwwNZ2l0aHViLWhvc3RlZDA+BgorBgEEAYO/MAEMBDAMLmh0dHBzOi8vZ2l0aHViLmNvbS9leGVjdXRpb24tYXNzb2NpYXRlcy90aHJvbmUwOAYKKwYBBAGDvzABDQQqDCg3ODI1Yzk0Y2ZiMDRjMjIwNWUwZWNiNTMxYzU0NDNlNDZiNTllOWJiMCIGCisGAQQBg78wAQ4EFAwScmVmcy90YWdzL3YxMy4yNC4wMBoGCisGAQQBg78wAQ8EDAwKMTI1MzYyMTAyOTA3BgorBgEEAYO/MAEQBCkMJ2h0dHBzOi8vZ2l0aHViLmNvbS9leGVjdXRpb24tYXNzb2NpYXRlczAZBgorBgEEAYO/MAERBAsMCTMzMzA2ODU2MjBvBgorBgEEAYO/MAESBGEMX2h0dHBzOi8vZ2l0aHViLmNvbS9leGVjdXRpb24tYXNzb2NpYXRlcy90aHJvbmUvLmdpdGh1Yi93b3JrZmxvd3MvcmVsZWFzZS55bWxAcmVmcy90YWdzL3YxMy4yNC4wMDgGCisGAQQBg78wARMEKgwoNzgyNWM5NGNmYjA0YzIyMDVlMGVjYjUzMWM1NDQzZTQ2YjU5ZTliYjAUBgorBgEEAYO/MAEUBAYMBHB1c2gwYgYKKwYBBAGDvzABFQRUDFJodHRwczovL2dpdGh1Yi5jb20vZXhlY3V0aW9uLWFzc29jaWF0ZXMvdGhyb25lL2FjdGlvbnMvcnVucy81MzA0MTc1MDU1NS9hdHRlbXB0cy8xMBYGCisGAQQBg78wARYECAwGcHVibGljMFwGCisGAQQBg78wARgETgxMcmVwbzpleGVjdXRpb24tYXNzb2NpYXRlc0AzMzMwNjg1NjIvdGhyb25lQDEyNTM2MjEwMjk6cmVmOnJlZnMvdGFncy92MTMuMjQuMDCBiwYKKwYBBAHWeQIEAgR9BHsAeQB3AN09MGrGxxEyYxkeHJlnNwKiSl643jyt/4eKcoAvKe6OAAABos4F/BYAAAQDAEgwRgIhAOGtvME3z6hDuj8QgscOMKNts+JxL5sn9MFgKwa5LEjDAiEA2wFxzEKfAp/GOy7Cs//7GjbksKKeWL8QWFjFCDvGbtIwCgYIKoZIzj0EAwMDZwAwZAIwcbq47lOEejnxWR0X3FU1CPmmF2y01as07ItmNW6b9EU5PZmwrYj4ugRSJ3VJJey/AjBX/BWMANRvPzVIDv5V7ZVHRQiML7IKumRv7JImOVabyJ44R/bE4hoxcegGysFyheQ="
  const at = Date.parse("2026-12-31T21:33:48Z")
  expect(signedAt({ verificationMaterial: { certificate: { rawBytes } } })).toBe(at)
  const chain = { certificates: [{ rawBytes }] }
  expect(signedAt({ verificationMaterial: { x509CertificateChain: chain } })).toBe(at)
  // sigstore would check the one and this read the other
  const both = { certificate: { rawBytes }, x509CertificateChain: chain }
  expect(() => signedAt({ verificationMaterial: both })).toThrow("Two")
  for (const bad of [{}, { verificationMaterial: { certificate: { rawBytes: "AAAA" } } }])
    expect(() => signedAt(bad)).toThrow()
})
