# Lola

Pack leader. Agent orchestrator.

Lola is an Electron app that orchestrates multiple AI subagents ("pups") to work on tasks in parallel. It supports both the Devin CLI and Claude Code as backends.

## Prerequisites

- **Node.js** >= 18
- **Electron** (installed via devDependencies)
- One of:
  - [Devin CLI](https://docs.devin.ai) installed and on your `PATH`
  - [Claude Code](https://docs.anthropic.com/en/docs/claude-code) (`claude`) installed and on your `PATH`

## Installation

```bash
git clone https://github.com/cogdeasy/lola.git
cd lola
npm install
```

## Configuration

### CLI binary

Lola auto-detects which CLI to use by searching your `PATH` for `claude` then `devin`. You can override this with the `LOLA_DEVIN_BIN` environment variable:

```bash
# Use a specific binary
export LOLA_DEVIN_BIN=claude

# Or point to an absolute path
export LOLA_DEVIN_BIN=/usr/local/bin/claude
```

### Pack directory

Pup state is persisted to disk. By default it uses `~/.lola-pack`. Override with:

```bash
export LOLA_PACK_DIR=/path/to/pack/data
```

### MCP config

Lola reads MCP server configuration from the first file found:

1. `~/.config/cognition/config.json` (Devin)
2. `~/.claude/config.json` (Claude)
3. `~/.config/claude/config.json` (Claude alt)

## Running

```bash
# Auto-detect CLI
npm start

# Explicitly use Claude Code
npm run start:claude

# Explicitly use Devin CLI
npm run start:devin

# Development mode (opens DevTools)
npm run dev
```

## Testing

### E2E tests with mock backend

The repo includes a mock CLI (`e2e/mock-devin.js`) for testing without a real backend:

```bash
npm run demo
```

This runs Playwright e2e tests in headed mode with the mock backend.

### E2E tests with real CLI

```bash
# With Claude Code
npm run test:e2e:claude

# With Devin CLI
npm run test:e2e:devin
```

## Architecture

```
main.js          Electron main process — window management, IPC handlers, tray
pack-engine.js   Core orchestration — pup lifecycle, scent/hunt management, decomposition
preload.js       Context bridge — exposes IPC channels to renderer
renderer/
  index.html     App shell
  app.js         Renderer logic — views (chat, watch, pup detail, split), event handling
  styles.css     All styles
e2e/
  mock-devin.js  Mock CLI for testing
  *.spec.js      Playwright test specs
```

### Key concepts

| Term | Meaning |
|------|---------|
| **Pup** | A subagent instance (spawned CLI process) |
| **Scent** | A task/ticket assigned to a pup |
| **Hunt** | A group of scents executed together |
| **Bone** | A checkpoint/artifact saved by a pup |
| **Bark** | An inter-agent message |
| **Breed** | A pup specialty (e.g. coder, reviewer, researcher) |
| **Decompose** | Break a big goal into parallel subtasks via LLM |

## Cross-platform support

Lola runs on macOS, Linux, and Windows. The UI automatically adapts:

- macOS: hidden titlebar with traffic-light buttons
- Linux/Windows: standard titlebar with default padding

## License

MIT
