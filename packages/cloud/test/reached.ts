/** What is on the internet of a test (door.ts): the test's own servers, and nobody else. */
export function reached(
  url: URL,
  init: RequestInit,
  { HOSTS, OUTSIDE }: { readonly HOSTS: string; readonly OUTSIDE?: string },
): Promise<Response> {
  const path = url.pathname + url.search
  if (OUTSIDE && url.hostname.endsWith(".example.org"))
    return fetch(`${OUTSIDE}/web/${url.hostname}${path}`, init)
  if (!url.hostname.endsWith(".example"))
    return Promise.resolve(new Response("a test asks nobody outside", { status: 599 }))
  const headers = new Headers(init.headers)
  headers.set("x-test-host", url.host)
  return fetch(HOSTS + path, { ...init, headers })
}
