// Stands where a module is loaded and not used: whatever is asked of it is this again.
const nothing: any = new Proxy(function () {}, {
  get: (_, name) => (name === Symbol.toPrimitive || name === "then" ? undefined : nothing),
  apply: () => nothing,
  construct: () => nothing,
})
export const Database = nothing
export default nothing
