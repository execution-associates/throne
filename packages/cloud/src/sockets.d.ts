declare module "cloudflare:sockets" {
  /** A TCP line out of a Worker. It is refused to Cloudflare's own addresses. */
  export function connect(
    to: { hostname: string; port: number },
    options: { allowHalfOpen: boolean; secureTransport: "off" },
  ): unknown
}
