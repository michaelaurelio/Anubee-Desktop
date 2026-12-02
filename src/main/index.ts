import { app, BrowserWindow, ipcMain, dialog, Menu, clipboard, shell } from 'electron'
import { resolve } from 'path'
import { writeFileSync, readFileSync, existsSync, statSync } from 'node:fs'
import { GraphStore } from './graph-store'
import { buildCommands, buildSuggestReads } from './commands'
import { createMcpControl } from './mcp-control'
import { removeHandshake } from './mcp-handshake'
import { revokeDeviceGrant } from './mcp-log'
import { createDeviceGate, type GrantReply } from './mcp-device-gate'
import { createViewRequester } from './view-request'
import { randomUUID } from 'node:crypto'
import { loadThroughput, saveThroughput } from './ingest-calibration'
import { updateThroughput } from '@shared/ingest-estimate'
import type { Filter, Search } from '@shared/filter'
import { loadTags, loadSidecarRules, loadDismissed, sidecarPath } from './sidecar'
import type { Tag, Dismissed } from '@shared/project-store'
import { serializeSidecar, tagErrors } from '@shared/project-store'
import { serializeProject, parseProject, type ProjectBundle } from '@shared/project-file'
import type { RuleScope } from '@shared/rasp-heuristics'
import type { DiffRow } from '@shared/diff'
import { readHead, isModRun } from '@shared/mod-sniff'
import { readModRun } from './mod-run-reader'
import { ModProfileStore } from './mod-profile-store'
import { getModViewModel } from './mod-view-model'
import { isValidAnubeeDir, readModViewAssets, resolveAnubeeDir } from './anubee-dir'
import { routePrimary, guardNonPrimary, reloadRun, chooseProfileRun, ingestGuarded, ModRunGate, isAttackUrl } from './mod-routing'
import { installNavGuard } from './nav-guard'
import { pathToFileURL } from 'node:url'
import type { Summary, PrimaryResult } from './mod-routing'

// --- feature 9: tracer control -------------------------------------------
import { mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { readFile, open } from 'node:fs/promises'
import { preflight, startRun, pullResult, realAdb, realSpawner, type RunHandle } from './tracer-control'
import { createRunLifecycle } from './run-lifecycle'
import { startLive, dumpByBase, startWatch, stopAndWait, onceAsync, pullWatchArtifacts, checkByBases, type LiveEvent } from './native-lib-live'
import { makeBatcher, type Batcher } from '@shared/batcher'
import { loadConfig, saveConfig } from './tracer-config'
import { capById, composeRunArg, outJsonlPath, resolveSavePath, isSafePattern, validateStartRequest, type CapValues } from '@shared/tracer-caps'
import { isElf, specNames, type PathCheck, type PathStatus } from './path-check'
import { readdir, copyFile } from 'node:fs/promises'
import { basename } from 'node:path'

// DuckDB lives here in the main process; read_json runs on its own native
// threads, off the V8 heap, so there is no event array to ship over IPC. The
// renderer only ever asks for a table page, a bounded slice, or one record by id.
const store = new GraphStore()
let win!: BrowserWindow

// MCP control plane. Off at launch; the (Task 11) panel toggles it via mcp:setEnabled.
const toRenderer = (channel: string, data?: unknown): void => {
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, data)
}
// Round-trip: send mcp:deviceRequest {id, action}; the renderer answers on
// mcp:deviceReply {id, choice}. Replies are correlated by id; no reply within
// the timeout (or no window) is a deny.
const GRANT_TIMEOUT_MS = 120_000
const pendingGrants = new Map<string, (c: GrantReply) => void>()
ipcMain.on('mcp:deviceReply', (_e, m: { id?: unknown; choice?: unknown }) => {
  const done = typeof m?.id === 'string' ? pendingGrants.get(m.id) : undefined
  if (!done) return
  done(m.choice === 'once' || m.choice === 'session' ? m.choice : 'deny')
})
function askRendererForGrant(action: string): Promise<GrantReply> {
  return new Promise<GrantReply>(resolve => {
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return resolve('deny')
    const id = randomUUID()
    const finish = (c: GrantReply): void => {
      clearTimeout(timer); pendingGrants.delete(id); resolve(c)
    }
    const timer = setTimeout(() => finish('deny'), GRANT_TIMEOUT_MS)
    pendingGrants.set(id, finish)
    try { win.webContents.send('mcp:deviceRequest', { id, action }) } catch { finish('deny') }
  })
}
// MCP get_view: ask the renderer what the user is looking at, on demand only
// (mcp:viewRequest {id} -> mcp:viewReply {id, view}; see view-request.ts).
const viewRequester = createViewRequester({
  send: id => {
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return false
    win.webContents.send('mcp:viewRequest', { id })
    return true
  },
})
ipcMain.on('mcp:viewReply', (_e, m: unknown) => viewRequester.reply(m))
const control = createMcpControl({
  buildCommandMap: () => commands,
  userDataDir: () => app.getPath('userData'),
  emitToRenderer: toRenderer,
  // Live-refresh: an AI write via the server persists to the sidecar but the
  // renderer holds tags/dismissals in memory, so tell it to reload them.
  onWrite: () => toRenderer('project:changed'),
  // Reached only when the session is not already granted (the server checks
  // isDeviceGranted() first). Fails closed on error/timeout/no window.
  deviceGate: createDeviceGate({ ask: askRendererForGrant }),
})
// Stream channel to renderer and, when MCP control is on, to SSE subscribers
// (dotted name: 'trace:loaded' -> 'trace.loaded').
function send(channel: string, data?: unknown): void {
  toRenderer(channel, data)
  control.emit(channel.replace(/:/g, '.'), data)
}

const adb = realAdb()
const spawner = realSpawner()
// Tracks the single in-flight capture (activeRun/activeRunArgv/discardActive,
// now a phase-aware object - see run-lifecycle.ts). argv is kept alongside the
// run so a reattaching Capture modal instance (tracer:isRunning) can show the
// real running command instead of recomposing one from its own (possibly
// default) form state.
const runLifecycle = createRunLifecycle()
let activeLive: RunHandle | null = null
let activeWatch: RunHandle | null = null
// Device+host dirs for the current watcher run, set at nativelib:startLive
// (when a glob is given) so either teardown path (stopLive, or activeLive's
// own stream end) can pull and triage whatever the watcher caught.
let activeWatchDirs: { deviceDir: string; hostDir: string } | null = null
// Auto-check state for the current live capture: a per-run device+host check
// dir (created unconditionally, unlike the watcher's glob-gated dir), the
// batcher that coalesces mapped bases into one dump --now --check pass, the
// stream-clock origin checkedAtMs is stamped against (kept in sync with the
// map atMs origin - see nativelib:startLive), and the pid learned from the
// first [lib] line (no pid exists yet at startLive time).
let activeCheckBatcher: Batcher<string> | null = null
let liveCheckDir: { deviceDir: string; hostDir: string } | null = null
let liveT0 = 0
let livePid = 0

async function fileMd5(path: string): Promise<string> {
  try {
    return createHash('md5').update(await readFile(path)).digest('hex')
  } catch {
    return ''
  }
}

function runsDir(): string {
  const d = resolve(app.getPath('userData'), 'runs')
  mkdirSync(d, { recursive: true })
  return d
}

// Guards the window-X path: the renderer may hold an unsaved project (dirty
// tags/dismissed/rules), so 'close' is intercepted and handed to the renderer's
// save-on-close confirmation; allowClose flips true only after the renderer
// has answered (or had nothing to save).
let allowClose = false

let splash: BrowserWindow | null = null

function createSplash(): number {
  splash = new BrowserWindow({
    width: 440,
    height: 320,
    frame: false,
    transparent: true,
    resizable: false,
    alwaysOnTop: true,
    center: true,
    show: false,
    webPreferences: { contextIsolation: true },
  })
  if (process.env.ELECTRON_RENDERER_URL) splash.loadURL(`${process.env.ELECTRON_RENDERER_URL}/splash.html`)
  else splash.loadFile(resolve(__dirname, '../renderer/splash.html'))
  splash.once('ready-to-show', () => splash?.show())
  return Date.now()
}

function createWindow(): void {
  // Dev window/taskbar icon. Absent from the packaged bundle (out/** only), where
  // electron-builder's baked-in icon from build/icon.png takes over.
  const iconPath = resolve(__dirname, '../../build/icon.png')
  // ANUBEE_NO_SPLASH: skip the splash and show the main window immediately (used by
  // the screenshot harness / E2E so playwright's firstWindow() is the main window).
  const noSplash = !!process.env.ANUBEE_NO_SPLASH
  const splashShownAt = noSplash ? 0 : createSplash()

  win = new BrowserWindow({
    width: 1400,
    height: 900,
    show: noSplash, // when splashing, stay hidden until ready-to-show
    ...(existsSync(iconPath) ? { icon: iconPath } : {}),
    webPreferences: {
      preload: resolve(__dirname, '../preload/index.js'),
      contextIsolation: true,
    },
  })
  installNavGuard(win.webContents, process.env.ELECTRON_RENDERER_URL
    ?? pathToFileURL(resolve(__dirname, '../renderer/index.html')).href)
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(resolve(__dirname, '../renderer/index.html'))

  if (!noSplash) {
    // One-shot reveal: whichever path fires first (normal ready-to-show, or the
    // safety net below) shows the main window and tears down the splash; the
    // settled flag keeps the loser a no-op. isDestroyed guards a win closed
    // before reveal.
    let settled = false
    const revealMain = (): void => {
      if (settled) return
      settled = true
      if (!win.isDestroyed()) win.show()
      splash?.close()
      splash = null
    }
    win.once('ready-to-show', () => {
      // Keep the splash up at least 600ms so a fast load doesn't flash-and-vanish.
      const wait = Math.max(0, 600 - (Date.now() - splashShownAt))
      setTimeout(revealMain, wait)
    })
    // Safety net: if the renderer never reaches ready-to-show (load failure),
    // don't strand the user on the splash - force the main window through.
    setTimeout(revealMain, 8000)
  }

  win.on('close', e => {
    if (allowClose) return
    e.preventDefault()
    win.webContents.send('app:confirmClose')
  })

  // Open a run given on launch (ANUBEE_OPEN_FILE). Handy for CLI use and lets the
  // screenshot harness load a fixture without driving the native file dialog.
  const preload = process.env.ANUBEE_OPEN_FILE
  if (preload) win.webContents.once('did-finish-load', () => void openPrimary(preload).then(r => {
    if ('error' in r) toRenderer('modrun:error', r.error)
  }))

  Menu.setApplicationMenu(null) // single in-app File▾ toolbar; no native menu bar
}

// broadcast=true tells the renderer this is the new primary run (trace:loaded ->
// activeRunId + panel refresh). A compare (run B) load passes false so it stays
// off the active-run path and doesn't repaint the primary panels.
async function ingestPath(
  path: string,
  broadcast: boolean,
): Promise<{ runId: number; eventCount: number; errors: number; kinds: ('syscall' | 'funcs')[] }> {
  // Only the primary (broadcasting) open drives the renderer loading bar. A
  // compare-load (broadcast=false) emits no trace:loaded, so it must not raise a
  // bar that would never be cleared.
  const userData = app.getPath('userData')
  let fileBytes = 0
  // Cache the throughput read taken for the estimate and reuse it for the
  // post-ingest EWMA update - one disk read, single writer, no writer between.
  let throughput = 0
  if (broadcast) {
    try { fileBytes = statSync(path).size } catch { fileBytes = 0 }
    throughput = loadThroughput(userData)
    send('trace:estimate', { fileBytes, throughput })
  }
  const t0 = performance.now()
  // Centralize ingest failure here so all four broadcasting entry points
  // (run-open, project-open, capture-ingest, preload auto-load) clear the
  // renderer bar uniformly. Re-throw so the invoke still rejects and runLogged
  // keeps logging on the caller side.
  let summary: { runId: number; eventCount: number; errors: number; kinds: ('syscall' | 'funcs')[] }
  try {
    summary = await store.ingest(path, pct => send('trace:progress', pct), broadcast)
  } catch (e) {
    if (broadcast) send('trace:fail', { message: e instanceof Error ? e.message : String(e), file: basename(path) })
    throw e
  }
  const actualMs = performance.now() - t0
  if (broadcast && fileBytes > 0) {
    const next = updateThroughput(throughput, fileBytes, actualMs)
    saveThroughput(userData, next)
  }
  if (broadcast) send('trace:loaded', summary)
  return summary
}

function loadPath(path: string): Promise<{ runId: number; eventCount: number; errors: number; kinds: ('syscall' | 'funcs')[] }> {
  return ingestPath(path, true)
}

const modGate = new ModRunGate()
let profileStore: ModProfileStore | null = null
const modProfiles = (): ModProfileStore => (profileStore ??= new ModProfileStore(app.getPath('userData')))
const currentAnubeeDir = (): string | null =>
  resolveAnubeeDir({ saved: modProfiles().getAnubeeDir(), appPath: app.getAppPath() })
const sniff = {
  readHead: (p: string) => readHead(p),
  isModRun: (h: string[]) => {
    const dir = currentAnubeeDir()
    return dir ? isModRun(h, getModViewModel(dir).MOD_TYPES) : false
  },
}

// Primary open: a mod run goes to the Mod tab, anything else to the ingest.
function openPrimary(path: string) {
  return routePrimary(path, {
    ...sniff,
    readModRun,
    rememberedProfile: () => modProfiles().get(),
    markMod: p => modGate.remember(p),
    sendLoaded: p => toRenderer('modrun:loaded', p),
    ingest: p => ingestPath(p, true),
  })
}

// Every other ingest entry point refuses a mod run (and any guarded path).
const loadIngestOnly = (path: string, broadcast: boolean): Promise<Summary> =>
  ingestGuarded(path, broadcast, sniff, ingestPath)

async function openViaDialog(broadcast: boolean): Promise<PrimaryResult | null> {
  const r = await dialog.showOpenDialog(win, {
    filters: [{ name: 'Anubee JSONL', extensions: ['jsonl', 'json'] }],
    properties: ['openFile'],
  })
  if (r.canceled || !r.filePaths[0]) return null
  if (broadcast) return openPrimary(r.filePaths[0])
  return loadIngestOnly(r.filePaths[0], false) // a mod run or guarded path rejects; the caller's log shows the message
}

ipcMain.handle('modrun:chooseProfile', async (_e, runPath: string) => {
  await modGate.verify(runPath, sniff)
  const r = await dialog.showOpenDialog(win, { filters: [{ name: 'Noise profile', extensions: ['json'] }], properties: ['openFile'] })
  if (r.canceled || !r.filePaths[0]) return null
  return chooseProfileRun(runPath, r.filePaths[0], { gate: modGate, readModRun, rememberProfile: p => modProfiles().set(p) })
})
ipcMain.handle('modrun:reload', async (_e, runPath: string) => {
  await modGate.verify(runPath, sniff)
  return reloadRun(runPath, { gate: modGate, readModRun, rememberedProfile: () => modProfiles().get() })
})
ipcMain.handle('modrun:openExternal', async (_e, url: string) => {
  if (!isAttackUrl(url)) throw new Error('Only https://attack.mitre.org links can be opened')
  await shell.openExternal(new URL(url).href)
})
ipcMain.handle('modview:getAssets', () => {
  const anubeeDir = currentAnubeeDir()
  return { anubeeDir, assets: anubeeDir ? readModViewAssets(anubeeDir) : null }
})
ipcMain.handle('modview:chooseAnubeeDir', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Select Anubee repository folder',
    buttonLabel: 'Select Anubee folder',
    properties: ['openDirectory'],
  })
  if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true }
  const chosen = r.filePaths[0]
  if (!isValidAnubeeDir(chosen)) {
    return {
      ok: false,
      error: 'That folder does not contain tools/mod-view/. Please select the Anubee repository folder.',
    }
  }
  modProfiles().setAnubeeDir(chosen)
  return { ok: true, anubeeDir: chosen, assets: readModViewAssets(chosen) }
})

ipcMain.handle('tracer:config:get', () => loadConfig(app.getPath('userData')))
ipcMain.handle('tracer:config:set', (_e, cfg: { anubeeBinary: string; specsDir: string }) => {
  saveConfig(app.getPath('userData'), cfg)
})
function devicePreflight(pkg: string) {
  return preflight(adb, loadConfig(app.getPath('userData')), pkg, fileMd5,
    c => send('tracer:preflight-check', c))
}
ipcMain.handle('tracer:preflight', (_e, pkg: string) => commands['capture.preflight']({ pkg }))

// Validate the host paths the form currently holds so the Capture view can show
// green/red dots BEFORE a run. Pure decisions live in path-check; this does the
// IO. A binary is a readable ELF file; a specs dir exists and holds a .spec file.
async function checkHostPaths(binaryPath: string, specsDir: string): Promise<PathCheck> {
  let binary: PathStatus
  if (!binaryPath) {
    binary = { ok: false, detail: 'not set' }
  } else {
    try {
      const fh = await open(binaryPath, 'r')
      try {
        const buf = Buffer.alloc(4)
        await fh.read(buf, 0, 4, 0)
        binary = isElf(buf)
          ? { ok: true, detail: basename(binaryPath) }
          : { ok: false, detail: 'not an ELF binary' }
      } finally {
        await fh.close()
      }
    } catch {
      binary = { ok: false, detail: 'cannot read file' }
    }
  }

  let specs: PathStatus
  if (!specsDir) {
    specs = { ok: false, detail: 'not set' }
  } else {
    try {
      const names = await readdir(specsDir)
      const specFiles = names.filter(n => n.endsWith('.spec'))
      specs = specFiles.length
        ? { ok: true, detail: `${specFiles.length} spec(s)` }
        : { ok: false, detail: 'no .spec files here' }
    } catch {
      specs = { ok: false, detail: 'not a directory' }
    }
  }
  return { binary, specs }
}

ipcMain.handle('tracer:checkPaths', (_e, binaryPath: string, specsDir: string) =>
  checkHostPaths(binaryPath, specsDir))

ipcMain.handle('tracer:listSpecs', async (_e, specsDir: string): Promise<string[]> => {
  if (!specsDir) return []
  try {
    return specNames(await readdir(specsDir))
  } catch {
    return []
  }
})

ipcMain.handle('tracer:pickSavePath', async () => {
  const r = await dialog.showSaveDialog(win, {
    title: 'Save captured run as', defaultPath: 'capture.jsonl',
    filters: [{ name: 'JSONL', extensions: ['jsonl'] }],
  })
  return r.canceled ? undefined : r.filePath
})

ipcMain.handle('tracer:pickBinary', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Select the host anubee binary', properties: ['openFile'],
  })
  return r.canceled ? undefined : r.filePaths[0]
})

ipcMain.handle('tracer:pickSpecsDir', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Select the host specs directory', properties: ['openDirectory'],
  })
  return r.canceled ? undefined : r.filePaths[0]
})

// Device stdout is coalesced before it crosses IPC. 16ms is one frame at 60Hz,
// so the log still reads as live while cutting message volume by ~3 orders of
// magnitude on a chatty capture; the batch cap bounds any single message.
const LINE_FLUSH_MS = 16
const LINE_BATCH_MAX = 500

ipcMain.handle('tracer:start', (_e, capId: string, vals: Record<string, unknown>, timeoutSecs?: number, savePath?: string) =>
  commands['capture.start']({ capId, vals, timeoutSecs, savePath }))

async function captureStart(capId: string, vals: Record<string, unknown>, timeoutSecs?: number, savePath?: string) {
  const cap = capById(capId)
  if (!cap) throw new Error(`unknown capability ${capId}`)
  // The renderer's own SAFE_TOKEN/validateInputs gate (Capture form) is the
  // only thing standing between an arbitrary vals object and a string
  // executed as root on the device. contextIsolation + no nodeIntegration +
  // local file:// content make the renderer trusted today, but the barrier
  // belongs on this, the privileged side, regardless. Re-validate here.
  const startErr = validateStartRequest(cap, vals as CapValues, timeoutSecs)
  if (startErr) throw new Error(startErr)
  const ts = new Date().toISOString().replace(/[-:.]/g, '').slice(0, 15)
  const jsonlPath = cap.outputKind === 'jsonl' ? outJsonlPath(ts) : undefined
  const runArg = composeRunArg({ cap, vals: vals as never, timeoutSecs, jsonlPath })
  // One IPC message per stdout line saturates the renderer's event loop on an
  // unfiltered syscalls capture (measured 10k-15k lines/sec), which is what
  // left the Stop buttons unclickable: every message wakes the renderer, and
  // batching only inside the renderer cannot undo the cost of being woken that
  // often. Coalesce here instead, so the renderer sees tens of messages per
  // second rather than thousands. Buffer is per-run, so it cannot leak.
  const lineBuf: string[] = []
  let lineTimer: ReturnType<typeof setTimeout> | undefined
  const flushDeviceLines = (): void => {
    if (lineTimer !== undefined) { clearTimeout(lineTimer); lineTimer = undefined }
    if (lineBuf.length === 0) return
    send('tracer:lines', lineBuf.splice(0, lineBuf.length))
  }
  const onDeviceLine = (line: string): void => {
    lineBuf.push(line)
    // Send early on a big burst so one frame's batch stays bounded; otherwise
    // let the timer coalesce. LINE_BATCH_MAX is well under the renderer's
    // console cap, so no batch is large enough to stall a frame on its own.
    if (lineBuf.length >= LINE_BATCH_MAX) { flushDeviceLines(); return }
    if (lineTimer === undefined) lineTimer = setTimeout(flushDeviceLines, LINE_FLUSH_MS)
  }
  const run = startRun(spawner, adb, runArg, onDeviceLine)
  // runLifecycle.start throws 'a capture is already running' if one is
  // already active - clobbering it here would orphan the prior run: its Stop
  // buttons live only in whichever Capture instance started it, and if that
  // instance was closed (mid-run, via Escape/backdrop/X) there is no other
  // way to reach it. This only runs once startRun() has returned successfully,
  // so a synchronous throw from startRun() itself can never register a stale
  // argv (the earlier shape assigned activeRunArgv before calling startRun()).
  runLifecycle.start(runArg, run)

  let code = -1
  let runId: number | undefined
  let error: string | undefined
  try {
    ;({ code } = await run.done)
    // Land the tail before anything downstream reports completion, so no line
    // is stranded in the buffer when the run ends.
    flushDeviceLines()
    // The device-side process has exited: phase moves 'device' -> 'finishing'
    // (tracer:stop can no longer act on it - see requestStop) and hands back
    // + clears discardActive in the same step, so a Stop & discard click that
    // lands during the pull/ingest below cannot leak into the NEXT capture -
    // the bug this used to have when discardActive was cleared here directly
    // but the run stayed "active" (for tracer:isRunning) through the pull.
    const { wasDiscarded } = runLifecycle.markExited()
    // Tell whichever Capture instance is open that Stop no longer applies -
    // there is no live process left to signal. Sent on the discard path too:
    // that path skips the pull below, but the UI still needs to stop offering
    // Stop buttons that can no longer act, and previously got no phase at all.
    send('tracer:phase', { phase: 'finishing' })
    // Stop & discard: the analyst threw the run away, so do not pull or ingest.
    if (cap.outputKind === 'jsonl' && jsonlPath && !wasDiscarded) {
      const hostPath = resolveSavePath(savePath, resolve(runsDir(), `anubee-${ts}.jsonl`))
      const pulled = await pullResult(adb, 'jsonl', jsonlPath, hostPath)
      if (pulled.hostPath) {
        const summary = await loadIngestOnly(pulled.hostPath, true)
        runId = summary.runId
      }
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err)
  } finally {
    // Always resets phase/handle/argv/discardActive to idle, regardless of
    // outcome - the one place this run's state is guaranteed to end, so
    // discardActive above all cannot survive into the next tracer:start.
    // Also flush on the error path, where run.done threw before the flush above.
    flushDeviceLines()
    runLifecycle.finish()
    // Broadcast completion so whichever Capture modal instance is live can
    // finalize - the instance that started this run may have been closed and
    // replaced by a reattached one by the time this resolves.
    send('tracer:done', { code, kind: cap.outputKind, runId, error })
  }
  return { code, kind: cap.outputKind, runId, error }
}

ipcMain.handle('tracer:stop', (_e, discard?: boolean) => commands['capture.stop']({ discard }))

async function captureStop(discard?: boolean): Promise<void> {
  // Only acts in the 'device' phase: once the process has exited and
  // pull/ingest has taken over ('finishing'), there is nothing left to stop -
  // writing discardActive here would leak it into the NEXT capture and
  // silently drop its results (see run-lifecycle.ts's requestStop).
  const handle = runLifecycle.requestStop(discard === true)
  if (!handle) return
  await handle.stop()
}

ipcMain.handle('tracer:isRunning', () => ({
  running: runLifecycle.phase() !== 'idle', argv: runLifecycle.argv(), phase: runLifecycle.phase(),
}))

ipcMain.handle('trace:open', () => openViaDialog(true))
ipcMain.handle('trace:openCompare', () => openViaDialog(false))
ipcMain.handle('project:save', async (_e, runId: number, layout?: unknown) => {
  const info = store.runs().find(r => r.runId === runId)
  if (!info) return { error: 'no run loaded' }
  const engine: 'syscall' | 'func' = info.kinds.includes('funcs') && !info.kinds.includes('syscall') ? 'func' : 'syscall'
  const bundle: ProjectBundle = {
    formatVersion: 1, savedAt: new Date().toISOString(),
    run: { path: info.file, engine, eventCount: info.eventCount },
    tags: loadTags(info.file).tags,
    dismissed: loadDismissed(info.file),
    ruleOverrides: loadSidecarRules(info.file).rules,
    layout,
  }
  const def = basename(info.file).replace(/\.jsonl?$/i, '') + '.anubeeproj.json'
  const r = await dialog.showSaveDialog(win, { defaultPath: def, filters: [{ name: 'Anubee project', extensions: ['anubeeproj.json', 'json'] }] })
  if (r.canceled || !r.filePath) return { canceled: true }
  writeFileSync(r.filePath, serializeProject(bundle))
  return { path: r.filePath }
})

ipcMain.handle('project:open', async () => {
  const r = await dialog.showOpenDialog(win, { filters: [{ name: 'Anubee project', extensions: ['anubeeproj.json', 'json'] }], properties: ['openFile'] })
  if (r.canceled || !r.filePaths[0]) return { canceled: true }
  const parsed = parseProject(readFileSync(r.filePaths[0], 'utf-8'))
  if (!parsed.bundle) return { error: parsed.error ?? 'invalid project file' }
  const b = parsed.bundle
  let runPath = b.run.path
  if (!existsSync(runPath)) {
    const rel = await dialog.showOpenDialog(win, { title: `Locate the run for this project (${basename(runPath)})`, filters: [{ name: 'Anubee JSONL', extensions: ['jsonl', 'json'] }], properties: ['openFile'] })
    if (rel.canceled || !rel.filePaths[0]) return { error: 'run file not found' }
    runPath = rel.filePaths[0]
  }
  // seed the run's sidecar from the bundle, then ingest (broadcasts trace:loaded -> renderer applies tags)
  const refusal = await guardNonPrimary(runPath, sniff)
  if (refusal) return { error: refusal }
  // Seeding normalises the bundle's tags, so a malformed one is dropped here and
  // the sidecar the renderer then loads is clean: report what was skipped now.
  const skipped = tagErrors(b.tags)
  writeFileSync(sidecarPath(runPath), serializeSidecar({ file: runPath, ingestedAt: b.savedAt }, b.tags, b.ruleOverrides, {}, b.dismissed))
  const summary = await loadPath(runPath)
  return { summary, layout: b.layout, tagErrors: skipped }
})
ipcMain.handle('app:quit', () => app.quit())
// Quit rail item and window-X both funnel through the renderer's confirm
// flow: it always answers exactly once, either 'close' (nothing to save, or
// the user resolved the prompt) or 'cancel' (stay open).
ipcMain.on('app:closeResponse', (_e, action: 'close' | 'cancel') => {
  if (action === 'cancel') return
  allowClose = true
  win.close()
})
ipcMain.on('app:requestClose', () => { win.close() })
const commands = buildCommands({
  store, runFileOf, userDataDir: () => app.getPath('userData'),
  loadPath: loadIngestOnly,
  view: () => viewRequester.request(),
  device: {
    preflight: devicePreflight, start: captureStart, stop: captureStop,
    startLive: nativelibStartLive, stopLive: nativelibStopLive,
    verify: nativelibVerify, dumpLib: nativelibDumpLib, exportArtifact: nativelibExportArtifact,
  },
})
ipcMain.handle('graph:runs', () => commands['graph.runs']())
ipcMain.handle('graph:table', (_e, filter: Filter, page: { limit: number; offset: number }, runId?: number) =>
  commands['graph.table']({ filter, page, runId }))
ipcMain.handle('graph:search', (_e, filter: Filter, search: Search, page: { limit: number; offset: number }, runId?: number) =>
  commands['graph.search']({ filter, search, page, runId }))
ipcMain.handle('graph:position', (_e, filter: Filter, id: number, runId?: number) =>
  commands['graph.position']({ filter, id, runId }))
ipcMain.handle('graph:count', (_e, filter: Filter, runId?: number) =>
  commands['graph.count']({ filter, runId }))
ipcMain.handle('graph:slice', (_e, filter: Filter, cap?: number, runId?: number) => commands['graph.slice']({ filter, cap, runId }))
ipcMain.handle('graph:stackRollup', (_e, filter: Filter, maxChains?: number, runId?: number) =>
  commands['graph.stackRollup']({ filter, maxChains, runId }))
ipcMain.handle('graph:eventById', (_e, id: number, runId?: number) => commands['graph.eventById']({ id, runId }))
ipcMain.handle('graph:coverage', (_e, runId?: number) => commands['graph.coverage']({ runId }))
ipcMain.handle('graph:nodeEvents', (_e, nodeId: string, filter: Filter, page: { limit: number; offset: number }, runId?: number) =>
  commands['graph.nodeEvents']({ nodeId, filter, page, runId }))
ipcMain.handle('graph:nodeEventCount', (_e, nodeId: string, filter: Filter, runId?: number) =>
  commands['graph.nodeEventCount']({ nodeId, filter, runId }))
ipcMain.handle('graph:highlightSets', (_e, nodeId: string, filter: Filter, runId?: number) => commands['graph.highlightSets']({ nodeId, filter, runId }))
ipcMain.handle('graph:recordChain', (_e, id: number, runId?: number) => commands['graph.recordChain']({ id, runId }))
ipcMain.handle('graph:nodeOffsets', (_e, nodeId: string, filter: Filter, runId?: number) =>
  commands['graph.nodeOffsets']({ nodeId, filter, runId }))

ipcMain.handle('nativelib:table', (_e, runId?: number) => commands['nativelib.table']({ runId }))

// The current live session's watcher teardown: stop the on-map watcher, wait
// for its device process to exit, THEN pull. The manifest is only flushed on
// anubee's graceful exit, so pulling earlier copies an empty manifest.jsonl
// and no artifact reaches the dock. Built per session with onceAsync, so the
// two teardown paths (Stop, and activeLive.done) share one run: the second
// caller awaits the first's wait instead of skipping it and pulling early.
let finishWatch: () => Promise<void> = async () => {}
function makeFinishWatch(): () => Promise<void> {
  return onceAsync(async () => {
    // Cleared only after the wait: a late [lib] line during Stop must still
    // see a watcher, or the startLive callback would spawn a fresh, unstopped one.
    const w = activeWatch
    if (w && !await stopAndWait(w)) send('nativelib:line', 'on-map watcher did not exit within 10s; pulling what is there')
    activeWatch = null
    await pullAndPushWatchArtifacts()
  })
}

// Pull + triage the watcher's device output dir and push whatever it caught
// to the renderer (finishWatch has already stopped it and waited for exit).
// activeWatchDirs is cleared synchronously before the pull's await, so it can
// never pull or push twice. pullWatchArtifacts itself never throws (the device dir
// is mkdir'd up front in nativelib:startLive, so a failed pull means a real
// device/adb fault, not "nothing matched"), but this still wraps the call so
// a rejection anywhere in the chain (e.g. adb.run itself rejecting) cannot
// escape as an unhandled rejection on this fire-and-forget teardown path.
async function pullAndPushWatchArtifacts(): Promise<void> {
  if (!activeWatchDirs) return
  const { deviceDir, hostDir } = activeWatchDirs
  activeWatchDirs = null
  try {
    const arts = await pullWatchArtifacts(adb, deviceDir, hostDir)
    if (arts.length > 0) send('nativelib:watchArtifacts', arts)
  } catch (e) {
    send('nativelib:line', `on-map artifact pull failed: ${e instanceof Error ? e.message : String(e)}`)
  }
}

// Cancels any pending auto-check flush and clears the check-dir/pid state.
// Synchronous, before any await - mirrors activeWatchDirs' null-before-await
// discipline so the other teardown path (stopLive vs. activeLive.done) sees
// it already cleared and no-ops, no double fire. cancel() drops a pending
// batch outright; an already-in-flight runCheck captured its dirs as
// checkByBases arguments before this runs, so nulling liveCheckDir here is
// safe for it too.
function teardownCheck(): void {
  activeCheckBatcher?.cancel()
  activeCheckBatcher = null
  liveCheckDir = null
  livePid = 0
}

// One batched dump --now --check pass over the given bases, fire-and-forget:
// a failure lands on the device log, not as a thrown error, since this runs
// off the debounce timer (auto-check) or the Verify button - neither has a
// caller ready to catch a rejection.
async function runCheck(pid: number, bases: string[]): Promise<void> {
  if (!liveCheckDir) return
  const { deviceDir, hostDir } = liveCheckDir
  // Capture liveT0 before the await too, same as the dirs above: a concurrent
  // restart cannot swap the clock origin out from under an in-flight check.
  const t0 = liveT0
  try {
    const results = await checkByBases(spawner, adb, pid, bases, deviceDir, hostDir,
      line => send('nativelib:line', line))
    send('nativelib:checkResults', { results, atMs: Date.now() - t0 })
  } catch (e) {
    send('nativelib:line', `auto-check failed: ${e instanceof Error ? e.message : String(e)}`)
  }
}

// The glob is validated here, at the IPC boundary, before anything is spawned:
// startWatch also guards internally (defence in depth for a pure module), but
// that guard fires from inside the [lib] stdout callback below - throwing there
// would surface as an unhandled error mid-stream, not a clean IPC rejection.
ipcMain.handle('nativelib:startLive', (_e, pkg: string, glob?: string) => commands['nativelib.startLive']({ pkg, glob }))

async function nativelibStartLive(pkg: string, glob?: string): Promise<void> {
  if (glob && !isSafePattern(glob)) throw new Error(`unsafe on-map glob: ${glob}`)
  // The watcher dir does not depend on the pid (unlike dumpLib's per-base
  // dir), so it is created here, up front - not inside the [lib] callback
  // below, since startWatch is synchronous and called from stdout handling.
  let watchDeviceDir: string | undefined
  let watchDirs: { deviceDir: string; hostDir: string } | undefined
  if (glob) {
    const ts = new Date().toISOString().replace(/[-:.]/g, '').slice(0, 15)
    watchDeviceDir = `/data/local/tmp/anubee-onmap-${ts}`
    const watchHostDir = resolve(runsDir(), `anubee-onmap-${ts}`)
    await adb.run(['shell', `su -c 'mkdir -p ${watchDeviceDir}'`])
    watchDirs = { deviceDir: watchDeviceDir, hostDir: watchHostDir }
  }
  // Unlike the watcher's dir, the auto-check dir is created on EVERY live
  // capture, glob or no glob - every mapped library is a candidate to check.
  const checkTs = new Date().toISOString().replace(/[-:.]/g, '').slice(0, 15)
  const checkDeviceDir = `/data/local/tmp/anubee-check-${checkTs}`
  const checkHostDir = resolve(runsDir(), `anubee-check-${checkTs}`)
  await adb.run(['shell', `su -c 'mkdir -p ${checkDeviceDir}'`])
  const checkDirs = { deviceDir: checkDeviceDir, hostDir: checkHostDir }
  // Coalesces a mapped-library burst into one batched check pass. livePid is
  // read at flush time (not capture time): no pid exists yet at startLive,
  // only once the first [lib] line arrives below.
  const checkBatcher = makeBatcher<string>(300, bases => { void runCheck(livePid, bases) })
  // liveT0 sits immediately before startLive (not at handler entry, above the
  // two mkdir awaits): startLive stamps its own t0 right before spawning, so
  // placing this here keeps the map atMs and checkedAtMs clocks in sync -
  // an entry-time liveT0 would drift by a device round-trip.
  liveT0 = Date.now()
  // startLive throws synchronously on an unsafe pkg token. Assign
  // activeWatchDirs only once startLive has returned without throwing, so a
  // rejected start does not orphan this run's freshly-mkdir'd dir - the next
  // run's teardown would otherwise pull a stale, unrelated directory.
  activeLive = startLive(spawner, adb, pkg, (ev: LiveEvent) => {
    if ('raw' in ev) send('nativelib:line', ev.raw)
    else if (ev.line.kind === 'lib') {
      send('nativelib:mapped', { ...ev.line, atMs: ev.atMs })
      // The pid becomes known on the first [lib] line, same as the watcher below.
      livePid = ev.line.pid
      // Queue only dumpable rows: a bracketed pseudo-path has no on-disk file
      // to compare and would just waste a slot against the 64-base cap.
      if (ev.line.library?.startsWith('/')) checkBatcher.add(ev.line.start)
      // Attach the watcher on the first [lib] line: that is where the pid becomes known.
      if (glob && watchDeviceDir && !activeWatch) {
        activeWatch = startWatch(spawner, adb, ev.line.pid, glob, watchDeviceDir, line => send('nativelib:watchLine', line))
      }
    } else send('nativelib:unmapped', { ...ev.line, atMs: ev.atMs })
  })
  activeWatchDirs = watchDirs ?? null
  finishWatch = makeFinishWatch()
  liveCheckDir = checkDirs
  activeCheckBatcher = checkBatcher
  activeLive.done.then(async () => {
    activeLive = null
    teardownCheck()
    // Ack Stop immediately: artifacts arrive on their own nativelib:watchArtifacts
    // channel and the dock is independent of streaming state, so nothing depends
    // on streamEnd waiting for the watcher stop + adb pull below. Sending it here
    // also means a rejection in either await (both under the catch below) can no
    // longer strand the view in "streaming" with no way to recover.
    send('nativelib:streamEnd')
    await finishWatch()
  }).catch(() => {})
}

ipcMain.handle('nativelib:stopLive', () => commands['nativelib.stopLive']())

async function nativelibStopLive(): Promise<void> {
  teardownCheck()
  if (activeLive) await activeLive.stop()
  await finishWatch()
}

// On-demand re-check of specific bases (Verify button / re-check all). A
// memory-vs-disk check is point-in-time and does not need a live stream, so
// unlike runCheck (the auto-check path, which reuses the streaming
// liveCheckDir), this allocates its own check dir on every call - mirroring
// nativelib:dumpLib below - and works whether or not a stream is active.
ipcMain.handle('nativelib:verify', (_e, pid: number, bases: string[]) => commands['nativelib.verify']({ pid, bases }))

async function nativelibVerify(pid: number, bases: string[]): Promise<void> {
  const ts = new Date().toISOString().replace(/[-:.]/g, '').slice(0, 15)
  const deviceDir = `/data/local/tmp/anubee-check-${ts}`
  const hostDir = resolve(runsDir(), `anubee-check-${ts}`)
  // atMs is stream-relative (same origin as a row's map time), consumed by the
  // evidence trail. Use liveT0, not Date.now(): liveT0 is module-level and not
  // reset on Stop, so `Date.now() - liveT0` stays on the map timeline even for a
  // verify run after the capture stopped. Matches runCheck's live auto-check.
  const t0 = liveT0
  try {
    const results = await checkByBases(spawner, adb, pid, bases, deviceDir, hostDir,
      line => send('nativelib:line', line))
    send('nativelib:checkResults', { results, atMs: Date.now() - t0 })
  } catch (e) {
    send('nativelib:line', `verify failed: ${e instanceof Error ? e.message : String(e)}`)
  }
}

ipcMain.handle('nativelib:dumpLib', (_e, pid: number, base: string) => commands['nativelib.dumpLib']({ pid, base }))

function nativelibDumpLib(pid: number, base: string) {
  const ts = new Date().toISOString().replace(/[-:.]/g, '').slice(0, 15)
  const deviceDir = `/data/local/tmp/anubee-dump-${ts}`
  const hostDir = resolve(runsDir(), `anubee-dump-${ts}`)
  return dumpByBase(spawner, adb, pid, base, deviceDir, hostDir,
    line => send('nativelib:line', line))
}

ipcMain.handle('nativelib:revealArtifact', (_e, path: string) => { shell.showItemInFolder(path) })

// The renderer picks the destination via the save dialog; the command only copies.
ipcMain.handle('nativelib:exportArtifact', async (_e, path: string) => {
  const r = await dialog.showSaveDialog(win, { defaultPath: basename(path) })
  if (r.canceled || !r.filePath) return { saved: false }
  return commands['nativelib.exportArtifact']({ path, dest: r.filePath, overwrite: true })
})

async function nativelibExportArtifact(path: string, dest: string) {
  await copyFile(path, dest)
  return { saved: true, path: dest }
}

// Copy via the main-process clipboard: navigator.clipboard is unreliable in the
// Electron renderer (permission/focus), so the popup + node menus route here.
ipcMain.handle('clipboard:write', (_e, text: string) => clipboard.writeText(text))
ipcMain.handle('rasp:suggest', (_e, runId?: number) => commands['rasp.suggest']({ runId }))
ipcMain.handle('rasp:rules:get', (_e, runId?: number) => commands['rasp.rules.get']({ runId }))

// Suggestions view evidence: renderer-only, never registered with the MCP control server.
const suggestReads = buildSuggestReads({ store, runFileOf, userDataDir: () => app.getPath('userData') })
ipcMain.handle('suggest:index', (_e, runId: number) => suggestReads['suggest.index']({ runId }))
ipcMain.handle('suggest:occurrences', (_e, runId: number, target: string, category: string, offset: number, limit: number) =>
  suggestReads['suggest.occurrences']({ runId, target, category, offset, limit }))
ipcMain.handle('suggest:positions', (_e, runId: number, target: string, category: string) =>
  suggestReads['suggest.positions']({ runId, target, category }))
ipcMain.handle('graph:eventsByIds', (_e, ids: number[], runId: number) => suggestReads['graph.eventsByIds']({ ids, runId }))

ipcMain.handle('rasp:rules:save', (_e, scope: 'global' | 'project', ruleScope: RuleScope, runId?: number) =>
  commands['rasp.rules.save']({ scope, ruleScope, runId }))

ipcMain.handle('rasp:rules:preview', (_e, rule: unknown, runId?: number) => commands['rasp.rules.preview']({ rule, runId }))

ipcMain.handle('graph:diffTable', (_e, runA: number, runB: number, filter: Filter, cap?: number) =>
  commands['graph.diffTable']({ runA, runB, filter, cap }))
ipcMain.handle('graph:diffSlice', (_e, runA: number, runB: number, nodeId: string, filter: Filter) =>
  commands['graph.diffSlice']({ runA, runB, nodeId, filter }))

function runFileOf(runId: number): { file: string; ingestedAt: string } {
  const info = store.runs().find(r => r.runId === runId)
  if (!info) throw new Error(`unknown runId ${runId}`)
  return { file: info.file, ingestedAt: info.ingestedAt }
}

ipcMain.handle('tags:load', (_e, runId: number) => commands['tags.load']({ runId }))
ipcMain.handle('tags:save', (_e, runId: number, tags: Tag[]) => commands['tags.save']({ runId, tags }))
ipcMain.handle('tags:orphans', (_e, runId: number, targets: string[]) => commands['tags.orphans']({ runId, targets }))
ipcMain.handle('suggest:dismissed:get', (_e, runId: number) => commands['suggest.dismissed.get']({ runId }))
ipcMain.handle('suggest:dismissed:save', (_e, runId: number, dismissed: Dismissed[]) =>
  commands['suggest.dismissed.save']({ runId, dismissed }))

ipcMain.handle('findings:export', async (_e, runId: number, format: 'md' | 'json') => {
  const r = await dialog.showSaveDialog(win, {
    defaultPath: `findings.${format}`,
    filters: [{ name: format === 'md' ? 'Markdown' : 'JSON', extensions: [format] }],
  })
  if (r.canceled || !r.filePath) return null
  return commands['findings.export']({ runId, format, path: r.filePath, overwrite: true })
})

ipcMain.handle('log:save', async (_e, text: string) => {
  const now = new Date()
  const p2 = (n: number) => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${p2(now.getMonth() + 1)}${p2(now.getDate())}_` +
    `${p2(now.getHours())}${p2(now.getMinutes())}${p2(now.getSeconds())}`
  const r = await dialog.showSaveDialog(win, {
    defaultPath: `anubee_${stamp}.log`,
    filters: [{ name: 'Log', extensions: ['log'] }],
  })
  if (r.canceled || !r.filePath) return null
  writeFileSync(r.filePath, text)
  return r.filePath
})

ipcMain.handle('mcp:getState', () => control.getState())
ipcMain.handle('mcp:setEnabled', async (_e, on: boolean) => {
  if (on) await control.enable()
  else await control.disable()
  return control.getState()
})
ipcMain.handle('mcp:revokeGrant', () => {
  revokeDeviceGrant()
  toRenderer('mcp:state', control.getState())
  return control.getState()
})

app.whenReady().then(createWindow)
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
app.on('before-quit', () => void store.close())
// Only the instance that owns the handshake (MCP on) removes it, so a second
// instance sharing userData cannot delete a live one.
app.on('will-quit', () => { if (control.isOn()) removeHandshake(app.getPath('userData')) })
