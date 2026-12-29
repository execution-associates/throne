// What a 1Password item is, whoever reads it.

/** One field of a 1Password item, as `op item get --format json` gives it. */
export interface OnePasswordField {
  readonly id: string
  readonly label: string
  readonly value?: string
  readonly section?: { readonly id?: string; readonly label?: string }
}

/** A 1Password item: its own and its vault's ids, its title, its fields. */
export interface OnePasswordItem {
  readonly id: string
  readonly title: string
  readonly vault: { readonly id: string; readonly name?: string }
  readonly fields: ReadonlyArray<OnePasswordField>
}

/**
 * An item's values by every path a reference may name a field by: its label
 * or id, alone (when no other field has that label) or after its section's
 * label or id, as `op read` takes them.
 */
export function fieldPaths(item: OnePasswordItem): ReadonlyMap<string, string> {
  // A path more than one field answers to (a label twice, one field's id
  // another's label) is left out, for `op read` to settle as it does.
  const claims = new Map<string, Set<number>>()
  item.fields.forEach((field, n) => {
    const names = [field.id, field.label]
    for (const section of [field.section?.label, field.section?.id]) {
      if (section) names.push(`${section}/${field.label}`, `${section}/${field.id}`)
    }
    for (const path of names) {
      if (!path) continue
      const set = claims.get(path) ?? new Set<number>()
      set.add(n)
      claims.set(path, set)
    }
  })
  const paths = new Map<string, string>()
  for (const [path, fields] of claims) {
    if (fields.size !== 1) continue
    const value = item.fields[[...fields][0]!]!.value
    if (typeof value === "string") paths.set(path, value)
  }
  return paths
}
