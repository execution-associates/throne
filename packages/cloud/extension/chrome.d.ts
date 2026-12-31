// Of Chrome's interface for extensions, what this one uses.
declare namespace chrome {
  interface Event<F> {
    addListener(hear: F): void
    removeListener(hear: F): void
  }
  interface Tab {
    readonly id?: number
    readonly url?: string
    readonly pendingUrl?: string
    readonly status?: string
    readonly active: boolean
    readonly groupId: number
    readonly windowId: number
    readonly openerTabId?: number
  }
  interface Sender {
    readonly tab?: Tab
    readonly id?: string
    readonly origin?: string
    readonly url?: string
    readonly frameId?: number
  }
  interface Area {
    get(name: string): Promise<Record<string, unknown>>
    set(what: Record<string, unknown>): Promise<void>
    remove(names: string | string[]): Promise<void>
    setAccessLevel(of: { accessLevel: "TRUSTED_CONTEXTS" }): Promise<void>
  }
  namespace runtime {
    const id: string
    function getManifest(): {
      version: string
      externally_connectable?: { matches: ReadonlyArray<string> }
    }
    function sendMessage(what: unknown): Promise<unknown>
    const onStartup: Event<() => void>
    const onInstalled: Event<() => void>
    const onMessageExternal: Event<
      (what: unknown, from: Sender, reply: (with_: unknown) => void) => boolean | undefined
    >
  }
  namespace storage {
    const local: Area
    const session: Area
    const onChanged: Event<
      (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: string) => void
    >
  }
  namespace tabs {
    function get(id: number): Promise<Tab>
    function query(of: {
      active?: boolean
      currentWindow?: boolean
      groupId?: number
    }): Promise<Tab[]>
    function create(of: { url: string; active: boolean }): Promise<Tab>
    function update(id: number, of: { url?: string; active?: boolean }): Promise<Tab>
    function reload(id: number, how: { bypassCache: boolean }): Promise<void>
    function group(of: {
      tabIds: number
      groupId?: number
      createProperties?: { windowId: number }
    }): Promise<number>
    function ungroup(ids: number | number[]): Promise<void>
    const onRemoved: Event<(id: number) => void>
    const onCreated: Event<(tab: Tab) => void>
  }
  namespace tabGroups {
    function get(id: number): Promise<{ id: number; windowId: number }>
    function update(id: number, of: { title?: string; color?: string }): Promise<unknown>
    const onRemoved: Event<(group: { id: number }) => void>
  }
  namespace permissions {
    interface Hosts {
      origins: string[]
    }
    function contains(of: Hosts): Promise<boolean>
    /** Chrome asks the person; only on a press of theirs, in a window of the extension's. */
    function request(of: Hosts): Promise<boolean>
    function remove(of: Hosts): Promise<boolean>
    function getAll(): Promise<{ origins?: string[] }>
    const onAdded: Event<() => void>
    const onRemoved: Event<() => void>
  }
  namespace webRequest {
    interface Request {
      readonly tabId: number
      readonly url: string
      readonly ip?: string
    }
    interface Heard {
      addListener(
        hear: (of: Request) => void,
        which: { urls: string[]; types: ["main_frame"] },
      ): void
      removeListener(hear: (of: Request) => void): void
    }
    const onBeforeRequest: Heard
    const onResponseStarted: Heard
  }
  namespace windows {
    function create(of: {
      url: string
      type: "popup"
      width: number
      height: number
      focused: boolean
    }): Promise<{ id?: number }>
    function remove(id: number): Promise<void>
    function get(id: number): Promise<{ id?: number }>
    const onRemoved: Event<(id: number) => void>
  }
  namespace scripting {
    function executeScript<A extends unknown[]>(of: {
      target: { tabId: number }
      files?: string[]
      func?: (...args: A) => unknown
      args?: A
    }): Promise<Array<{ result?: unknown }>>
  }
  namespace action {
    function setBadgeText(of: { text: string }): Promise<void>
    function setBadgeBackgroundColor(of: { color: string }): Promise<void>
  }
}
declare namespace chrome {
  interface Port {
    readonly name: string
    readonly sender?: Sender
    postMessage(value: unknown): void
    onMessage: Event<(data: { id: string; result: unknown }) => void>
    onDisconnect: Event<() => void>
  }
  namespace runtime {
    function getURL(path: string): string
    const onConnectExternal: Event<(port: Port) => void>
    const onMessage: Event<
      (what: unknown, from: Sender, reply: (value: unknown) => void) => boolean | undefined | void
    >
  }
  namespace sidePanel {
    function open(opts: { windowId: number }): Promise<void>
  }
  namespace tabs {
    const onActivated: Event<(tab: { tabId: number; windowId: number }) => void>
    const onUpdated: Event<(id: number, changes: { groupId?: number; status?: string }) => void>
  }
  namespace action {
    function setPopup(opts: { tabId: number; popup: string }): Promise<void>
    const onClicked: Event<(tab: Tab) => void>
  }
  namespace windows {
    function update(id: number, opts: { focused: boolean }): Promise<unknown>
  }
}
