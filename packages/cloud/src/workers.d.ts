// The module Cloudflare's runtime gives a Worker, as far as it is used here (cloudflare.d.ts).
declare module "cloudflare:workers" {
  export abstract class DurableObject<Env> {
    constructor(ctx: DurableObjectState, env: Env)
    protected readonly ctx: DurableObjectState
    protected readonly env: Env
    fetch?(request: Request): Response | Promise<Response>
    alarm?(): void | Promise<void>
  }
  /** This Worker's own entrypoints. */
  export const exports: object
  export abstract class RpcTarget {}
  export abstract class WorkerEntrypoint<Env = unknown, Props = unknown> {
    protected readonly ctx: {
      waitUntil(work: Promise<unknown>): void
      readonly props: Props
      readonly exports: OwnExports
    }
    protected readonly env: Env
    fetch?(request: Request): Response | Promise<Response>
  }
}
