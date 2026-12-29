// What this page may offer. A throne on a machine offers all that throne has. One on no machine
// (packages/cloud) says in its fleet what there is to offer (`Fleet.can`), and nothing is guessed.
export interface Offering {
  readonly can?: ReadonlyArray<string> | undefined
}

/** Whether there is a machine under it, with terminals to look at and to open. */
export const hasTerminals = ({ can }: Offering): boolean =>
  can === undefined || can.includes("terminals")

/** Whether it names something that a throne on a machine has no such thing for, or in another way. */
export const offers = ({ can }: Offering, what: string): boolean => can?.includes(what) === true
