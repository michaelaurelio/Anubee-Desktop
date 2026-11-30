# Anubee-Desktop

[![License: GPLv2](https://img.shields.io/badge/License-GPLv2-blue.svg)](LICENSE)

Electron desktop apps for [Anubee](https://github.com/michaelaurelio/Anubee) tracing tools.
Renders the **syscall → native → Java** call-chain mapping so an analyst can see
which block of a custom native library implements a given RASP behavior (root /
debugger / emulator / integrity / hook detection) and which app-package Java
method reached it.

## Prerequisites

- **Node.js** + **npm** (Electron v42 toolchain).
- A native build toolchain for the **DuckDB** native module (rebuilt for
  Electron's ABI via `electron-builder install-app-deps`).

## Build

```bash
npm install      # postinstall rebuilds the DuckDB binding for Electron
npm run dev      # launch the app
npm test         # unit + integration (vitest)
npm run typecheck
```

## Mod tab (mod runs)

The **Mod** tab shows an `anubee mod` run as Anubee's run view: what the sample did,
in order, with the lab's own actions told apart. Open a mod run with **Open JSONL**
(Open in the rail, Ctrl+O, or the Mod tab's own button); Desktop recognizes it as a
mod run and routes it to the Mod tab instead of the graph. Syscall and funcs runs
open as before.

- **Noise profile.** Looked up in this order: the profile you chose with *Change
  profile...*, `noise-profile.json` next to the run, in its parent folder, in its
  grandparent folder, the one remembered from last time, then none (the view then
  says nothing is hidden). The header names the file and which step found it.
- **Files read.** Only the run file, its `.marks`, `meta.txt`, `badging.txt` and the
  profile candidates above, each by exact name. Folders are never listed and
  anything inside a `payloads/` folder is never read.
- **Refused.** Compare, project-open, Capture and MCP refuse a mod run with a
  message pointing at Open JSONL.
- **Defanging.** Hosts, IPs and URLs the sample contacted show defanged
  (`203.0.113[.]5`, `hxxp://...`) so they cannot be clicked by accident. Each
  indicator has **Copy** (defanged); only indicators whose shown value differs
  from the raw one (network values) also have **Copy raw**.
- ATT&CK links open in your browser; the window never navigates to them.

## MCP server

### 1. Build the server

```bash
cd tools/anubee-mcp-ts
npm install
npm run build        # tsc -> dist/index.js
```

### 2. Register it with your MCP client

Claude Code:

```bash
claude mcp add anubee -- node /<path-to-directory>/Anubee-Desktop/tools/anubee-mcp-ts/dist/index.js
```

Other clients (JSON config):

```json
{
  "mcpServers": {
    "anubee": {
      "command": "node",
      "args": ["/<path-to-directory>/Anubee-Desktop/tools/anubee-mcp-ts/dist/index.js"]
    }
  }
}
```

### 3. Enable MCP control

Start the app, click **MCP** in the left rail, and switch
**Allow AI control (MCP)** to **On**.

See [tools/anubee-mcp-ts/README.md](tools/anubee-mcp-ts/README.md) for the full
tool list.

## License

See [LICENSE](LICENSE).
