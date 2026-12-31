export interface UpdateState {
  current: string
  latest: string | null
  notes: string
  url: string
  mode: "cloud" | "source" | "service" | "legacy" | "program" | "readonly" | "unsupported"
  enabled: boolean
  checks: boolean
  unverified: string | null
  days: number[]
  time: string
  zone: string
  /** How old a release must be before it is installed automatically. */
  waitDays: number
  dismissed: string | null
  checkingError: string | null
  verificationError: string | null
  checkedAt: number | null
  busy: boolean
  failed: boolean
  result: string | null
  owner: boolean
}

export const cloudUpdates = (): UpdateState => ({
  current: "",
  latest: null,
  notes: "",
  url: "",
  mode: "cloud",
  enabled: false,
  checks: false,
  unverified: null,
  days: [0, 1, 2, 3, 4, 5, 6],
  time: "04:00",
  zone: "UTC",
  waitDays: 0,
  dismissed: null,
  checkingError: null,
  verificationError: null,
  checkedAt: null,
  busy: false,
  failed: false,
  result: null,
  owner: false,
})
