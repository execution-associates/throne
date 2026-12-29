// Ajv writes a program for each schema and runs it, which a Worker may not. This is as much of Ajv
// as throne and the MCP SDK use, on a validator that reads the schema instead.
import { Validator, type Schema } from "@cfworker/json-schema"

interface Validate {
  (value: unknown): boolean
  errors: Array<{ instancePath: string; message: string }> | null
}

const validating = (validator: Validator): Validate => {
  const validate: Validate = Object.assign(
    (value: unknown) => {
      const { valid, errors } = validator.validate(value)
      validate.errors = valid
        ? null
        : errors.map((one) => ({
            instancePath: one.instanceLocation.replace(/^#/, ""),
            message: one.error,
          }))
      return valid
    },
    { errors: null },
  )
  return validate
}

export default class Ajv {
  private readonly named = new Map<string, Schema>()
  private readonly made = new Map<string, Validate>()

  addSchema(schema: object): this {
    const { $id } = schema as { $id?: string }
    if ($id) this.named.set($id, schema as Schema)
    return this
  }

  compile(schema: object): Validate {
    return validating(new Validator(schema as Schema, "2020-12", true))
  }

  getSchema(at: string): Validate | undefined {
    const made = this.made.get(at)
    if (made) return made
    const [id, path = ""] = at.split("#")
    const whole = this.named.get(id!)
    if (!whole) return undefined
    const validator = new Validator({ $ref: `${id}#${path}` } as Schema, "2020-12", true)
    validator.addSchema(whole)
    const validate = validating(validator)
    this.made.set(at, validate)
    return validate
  }

  errorsText(errors: Validate["errors"]): string {
    return (errors ?? []).map((one) => `data${one.instancePath} ${one.message}`).join(", ")
  }
}
export { Ajv }
/** The formats are the validator's own. */
export const addFormats = <T>(ajv: T): T => ajv
