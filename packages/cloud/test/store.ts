// What a test asks of throne's store.ts, from the object it runs in.
import type { Db } from "@throne/chat-server/pg"
import { fresh } from "../src/db/sqlite.ts"
let storage: DurableObjectStorage
export const setStorage = (one: DurableObjectStorage) => {
  storage = one
}
export const storageHere = () => storage
export const memoryStore = (): Promise<Db> => fresh(storage)
export const migrateAll = async () => {}
export const stateDir = () => "/tmp"
export const databaseUrl = () => undefined
export const openStore = memoryStore
