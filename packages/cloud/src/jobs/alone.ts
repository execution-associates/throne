// Loaded first where somebody else's code runs: it can't call the isolate it is in. Each such call
// would be a new one to Cloudflare, with limits of its own, and one part could go on without end.
import { exports } from "cloudflare:workers"

// A proxy gives nothing for a property that its own object holds fast with another value.
Object.defineProperty(exports, "default", { value: undefined })
