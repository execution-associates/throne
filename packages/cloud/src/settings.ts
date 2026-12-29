// How every isolate of the cloud's runs: the Worker, a machine and a job's script. What is changed
// here changes the names they are loaded by (guard.ts, jobs/host.ts), or those loaded before would
// go on as they were.
export const runtime = {
  compatibilityDate: "2026-12-17",
  compatibilityFlags: [
    "nodejs_compat",
    "fetch_redirect_error",
    // What is fetched goes by the public way, also to the site's own addresses.
    "global_fetch_strictly_public",
  ],
}

/** The same for somebody else's code, which is given nothing to call its own isolate by (jobs/alone.ts). */
export const foreign = {
  ...runtime,
  compatibilityFlags: [...runtime.compatibilityFlags, "disable_ctx_exports"],
}
