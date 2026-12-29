// What a test asks of Postgres's side (packages/chat/server/src/pg.ts), from the object it runs in.
export * from "../../chat/server/src/pg.ts"
import type { Db } from "../../chat/server/src/pg.ts"
import { memoryStore } from "./store.ts"
export const memoryDb = (): Promise<Db> => memoryStore()
export const scratchDb = async () => ({ db: await memoryStore(), address: "" })
