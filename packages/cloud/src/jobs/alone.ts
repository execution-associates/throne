// Loaded first where somebody else's code runs: it can't call the isolate it is in. Each such call
// would be a new one to Cloudflare, with limits of its own, and one part could go on without end. The
// flag that such an isolate is loaded with (settings.ts, `foreign`) leaves its entrypoints out of what
// Cloudflare hands to them, `ctx`; the module still has them, and here is what they are taken from.
import { exports } from "cloudflare:workers"

// A proxy gives nothing for a property that its own object holds fast with another value.
Object.defineProperty(exports, "default", { value: undefined })
