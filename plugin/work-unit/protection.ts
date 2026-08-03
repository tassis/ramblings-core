import path from "node:path"
import { lstat, realpath } from "node:fs/promises"

const FILE_TOOLS = new Set(["edit", "write", "patch", "apply_patch"])

export async function assertWorkUnitToolCallSafe(projectRoot: string, toolName: string, args: unknown, directory = projectRoot) {
  if (FILE_TOOLS.has(toolName)) {
    for (const candidate of pathArguments(args)) {
      await assertNotWorkUnitPath(projectRoot, path.resolve(directory, candidate), toolName)
    }
    const patch = typeof args === "object" && args && "patchText" in args ? args.patchText : args
    if (typeof patch === "string") {
      for (const match of patch.matchAll(/^\*\*\* (?:Add File|Delete File|Update File|Move to): (.+)$/gm)) {
        await assertNotWorkUnitPath(projectRoot, path.resolve(directory, match[1].trim()), toolName)
      }
    }
    return
  }
  if ((toolName === "shell" || toolName === "bash") && args && typeof args === "object" && "command" in args && typeof args.command === "string") {
    const cwd = "workdir" in args && typeof args.workdir === "string" ? path.resolve(directory, args.workdir) : directory
    await assertNotWorkUnitPath(projectRoot, cwd, toolName)
    const normalizedRoot = path.join(projectRoot, ".ramblings", "work")
    const command = args.command.replaceAll("\\", "/")
    if (/\.ramblings\/work(?:\/|\b)/.test(command) || (/\.ramblings\b/.test(command) && /\bwork(?:\/|\b)/.test(command)) || command.includes(normalizedRoot)) {
      throw new Error("Direct shell mutation of canonical Work Unit paths is forbidden; use Ramblings lifecycle tools.")
    }
    const tokens = command.split(/\s+/).map((token) => token.replace(/^["']|["';|&]$/g, "")).filter(Boolean)
    for (const [index, token] of tokens.entries()) {
      const candidate = tokens[index - 1] === "cd" || token.includes("/") || token.startsWith(".") ? token : null
      if (candidate && !candidate.startsWith("-") && !/^(?:rm|mv|cp|cd|touch|mkdir)$/.test(candidate)) await assertNotWorkUnitPath(projectRoot, path.resolve(cwd, candidate), toolName)
    }
  }
}

function pathArguments(args: unknown) {
  if (!args || typeof args !== "object") return []
  const value = args as Record<string, unknown>
  return ["filePath", "filepath", "file_path", "path", "target", "destination"]
    .map((key) => value[key])
    .filter((candidate): candidate is string => typeof candidate === "string")
}

async function assertNotWorkUnitPath(projectRoot: string, candidate: string, toolName: string) {
  const absolute = await resolveExistingPrefix(path.resolve(projectRoot, candidate))
  const workRoot = path.join(projectRoot, ".ramblings", "work")
  const physicalWorkRoot = await resolveExistingPrefix(workRoot)
  const relative = path.relative(physicalWorkRoot, absolute)
  if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) {
    throw new Error(`${toolName} cannot modify canonical Work Unit paths; use Ramblings lifecycle tools.`)
  }
}

async function resolveExistingPrefix(candidate: string): Promise<string> {
  const suffix: string[] = []
  let current = candidate
  while (true) {
    try {
      await lstat(current)
      return path.join(await realpath(current), ...suffix.reverse())
    } catch (error) {
      if (!error || typeof error !== "object" || !("code" in error) || error.code !== "ENOENT") throw error
      const parent = path.dirname(current)
      if (parent === current) return candidate
      suffix.push(path.basename(current))
      current = parent
    }
  }
}
