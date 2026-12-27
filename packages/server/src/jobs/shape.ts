import { parse } from "@babel/parser"
import { traverseFast, type Node } from "@babel/types"
import { Duration } from "effect"
import { sdkPackage } from "./former-name.ts"

export interface ShapeStep {
  kind: string
  name: string
  description?: string
  step?: string
  next?: Array<{ to: string; label: string }>
}

const literal = (node: Node | undefined) => {
  if (node?.type === "StringLiteral") return node.value
  if (node?.type === "TemplateLiteral" && !node.expressions.length)
    return node.quasis[0]?.value.cooked
  return undefined
}

const property = (node: Node | undefined, name: string) => {
  if (node?.type !== "ObjectExpression") return undefined
  for (const p of node.properties) {
    if (p.type === "SpreadElement" || p.computed) continue
    if ((p.key.type === "Identifier" ? p.key.name : literal(p.key)) === name)
      return p.type === "ObjectMethod" ? p : p.value
  }
  return undefined
}

// Read literal metadata only. Never load a job module in the server.
function workflowOf(value: Node | null | undefined): ShapeStep[] {
  while (value?.type === "TSSatisfiesExpression" || value?.type === "TSAsExpression")
    value = value.expression
  if (value?.type !== "ArrayExpression" || !value.elements.length)
    throw new SyntaxError("workflow needs a nonempty literal array of stages")
  const ids = new Set<string>()
  const steps = new Set<string>()
  const stages = value.elements.map((stage, index) => {
    if (stage?.type !== "ObjectExpression")
      throw new SyntaxError(`workflow stage ${index + 1} needs an object`)
    const id = literal(property(stage, "id"))
    const description = literal(property(stage, "description"))?.trim()
    if (!id?.trim() || !description || ids.has(id))
      throw new SyntaxError(`workflow stage ${index + 1} needs a unique id and description`)
    ids.add(id)
    const checkpoint = property(stage, "step")
    const step = literal(checkpoint)
    if (checkpoint && (!step?.trim() || steps.has(step)))
      throw new SyntaxError(`workflow stage ${id} needs a unique literal step key`)
    if (step) steps.add(step)
    const links = property(stage, "next")
    const next: Array<{ to: string; label: string }> = []
    if (!links) {
      const target = value.elements[index + 1]
      if (target) next.push({ to: literal(property(target, "id")) ?? "", label: "" })
    } else if (links.type === "ObjectExpression") {
      for (const branch of links.properties) {
        if (branch.type !== "ObjectProperty" || branch.computed)
          throw new SyntaxError(`workflow stage ${id} needs literal branches`)
        const label = branch.key.type === "Identifier" ? branch.key.name : literal(branch.key)
        if (!label?.trim()) throw new SyntaxError(`workflow stage ${id} needs a branch label`)
        next.push({ to: literal(branch.value) ?? "", label })
      }
    } else next.push({ to: literal(links) ?? "", label: "" })
    return { kind: "stage", name: id, description, ...(step ? { step } : {}), next }
  })
  for (const stage of stages) {
    for (const { to } of stage.next) {
      if (!ids.has(to))
        throw new SyntaxError(`workflow stage ${stage.name} points to unknown stage ${to}`)
    }
  }
  return stages
}

/** What of the library a run does that is drawn, and where each has its options. */
const drawnCalls: Record<string, { readonly kind: string; readonly options: number }> = {
  "Step.run": { kind: "step", options: 1 },
  sleep: { kind: "sleep", options: 1 },
  waitFor: { kind: "waitFor", options: 1 },
  tellBot: { kind: "bot", options: 2 },
  agent: { kind: "agent", options: 0 },
  push: { kind: "push", options: 2 },
  "Command.unit": { kind: "step", options: 1 },
}

/** "2 hours" as "2h": what the library calls a wait in its run (sdk/index.ts's sleep). */
function waitName(node: Node | undefined): string | undefined {
  const given = node?.type === "NumericLiteral" ? node.value : literal(node)
  if (given === undefined) return undefined
  let wait: number
  try {
    wait = Math.ceil(Duration.toMillis(given as Duration.Input))
  } catch {
    return undefined
  }
  const sizes = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000 }
  const whole = Object.entries(sizes).find(([, size]) => wait > 0 && wait % size === 0)
  return whole ? `${wait / whole[1]}${whole[0]}` : `${wait}ms`
}

/**
 * The steps a script names, in the order they are written: from its default
 * export through what it uses of its own file. Only what is imported from
 * `throne` counts, so a database's `run` is no step.
 */
export function shapeOf(
  code: string,
  invalid?: (message: string) => never,
  bundled = false,
): readonly ShapeStep[] {
  let body
  try {
    body = parse(code, {
      sourceType: "module",
      plugins: bundled ? [] : ["typescript"],
      attachComment: false,
    }).program.body
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    // A broken revision still needs to open in the editor.
    if (bundled) invalid?.(`main.ts: // @bun requires plain JavaScript. ${error.message}`)
    return []
  }
  /** What this file has at its top, by name. */
  const own = new Map<string, Node>()
  /** The library's names, by what they are called here. */
  const library = new Map<string, string>()
  let entry: Node | undefined
  for (const statement of body) {
    const declaration =
      statement.type === "ExportNamedDeclaration" ? statement.declaration : statement
    if (statement.type === "ImportDeclaration") {
      if (statement.source.value !== sdkPackage) continue
      for (const one of statement.specifiers)
        if (one.type === "ImportSpecifier")
          library.set(
            one.local.name,
            one.imported.type === "Identifier" ? one.imported.name : one.imported.value,
          )
    } else if (declaration?.type === "VariableDeclaration") {
      for (const one of declaration.declarations) {
        if (one.id.type !== "Identifier" || !one.init) continue
        if (statement.type === "ExportNamedDeclaration" && one.id.name === "workflow")
          try {
            return workflowOf(one.init)
          } catch (error) {
            if (!(error instanceof SyntaxError)) throw error
            // Older revisions with invalid metadata must still open for editing.
            invalid?.(error.message)
          }
        own.set(one.id.name, one.init)
      }
    } else if (declaration?.type === "FunctionDeclaration" && declaration.id)
      own.set(declaration.id.name, declaration)
    else if (statement.type === "ExportDefaultDeclaration") entry = statement.declaration
    // As a bundle has it: export { x as default }.
    else if (statement.type === "ExportNamedDeclaration" && !statement.source)
      for (const one of statement.specifiers)
        if (
          one.type === "ExportSpecifier" &&
          (one.exported.type === "Identifier" ? one.exported.name : one.exported.value) ===
            "default"
        )
          entry = one.local
  }
  const out: ShapeStep[] = []
  const seen = new Set<Node>()
  const nameOf = (callee: Node): string | undefined => {
    if (callee.type === "Identifier") return library.get(callee.name)
    if (callee.type !== "MemberExpression" || callee.computed) return undefined
    const { object, property: member } = callee
    if (member.type !== "Identifier" || object.type !== "Identifier") return undefined
    const of = library.get(object.name)
    return of === undefined ? undefined : `${of}.${member.name}`
  }
  const visit = (root: Node | undefined) => {
    if (!root || seen.has(root)) return
    seen.add(root)
    traverseFast(root, (node) => {
      if (node.type === "Identifier") visit(own.get(node.name))
      if (node.type !== "CallExpression") return
      const { callee } = node
      const [first] = node.arguments
      const called = nameOf(callee)
      const drawn = called === undefined ? undefined : drawnCalls[called]
      if (drawn) {
        const { kind } = drawn
        const given =
          kind === "agent"
            ? literal(property(first, "title") ?? property(first, "repo"))
            : kind === "sleep"
              ? waitName(first)
              : literal(first)
        const name = called === "Command.unit" && given ? `run ${given}` : given
        if (!name) return
        const description = literal(property(node.arguments[drawn.options], "description"))?.trim()
        out.push(description ? { kind, name, description } : { kind, name })
      } else if (
        // Another job, by its definition: resize.call(…)
        callee.type === "MemberExpression" &&
        callee.property.type === "Identifier" &&
        (callee.property.name === "call" || callee.property.name === "start") &&
        callee.object.type === "Identifier"
      ) {
        const defined = own.get(callee.object.name)
        const made = defined?.type === "CallExpression" ? nameOf(defined.callee) : undefined
        const name =
          defined?.type === "CallExpression" && made?.endsWith(".define")
            ? literal(defined.arguments[0])
            : callee.object.name
        if (name && (made !== undefined || !own.has(callee.object.name)) && first !== undefined)
          out.push({ kind: callee.property.name === "call" ? "run" : "start", name })
      }
    })
  }
  visit(entry)
  return out
}
