import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve, relative } from "node:path";

/**
 * Multi-Folder / Multi-Repo Workspaces for code.os.software & climb.os.software.
 * Supports 1..N attached folders per workspace, strict root jailing, coordinated git worktrees,
 * Git-aware file exploration, and multi-repo diff/land.
 */

export interface WorkspaceFolder {
  alias: string;
  host: "local" | string;
  path: string;
  isGit: boolean;
  role: "primary" | "companion" | "readonly";
}

export interface Workspace {
  id: string;
  name: string;
  folders: WorkspaceFolder[];
  createdAt: number;
}

export interface ThreadWorktree {
  alias: string;
  repoPath: string;
  worktreePath: string;
  branch: string;
  baseRef: string;
  readonly: boolean;
}

export class WorkspaceManager {
  readonly workspaces = new Map<string, Workspace>();

  createWorkspace(id: string, name: string, folderPaths: Array<{ path: string; alias?: string; host?: string; role?: "primary" | "companion" | "readonly" }>): Workspace {
    if (folderPaths.length === 0) throw new Error("A workspace requires at least one folder.");
    const seen = new Set<string>();
    const folders: WorkspaceFolder[] = folderPaths.map((f, idx) => {
      const abs = resolve(f.path);
      const base = (f.alias || basename(abs) || `folder-${idx + 1}`).toLowerCase().replace(/[^a-z0-9_-]/g, "-");
      let alias = base;
      let n = 2;
      while (seen.has(alias)) {
        alias = `${base}-${n++}`;
      }
      seen.add(alias);
      return {
        alias,
        host: f.host ?? "local",
        path: abs,
        isGit: existsSync(join(abs, ".git")),
        role: f.role ?? (idx === 0 ? "primary" : "companion"),
      };
    });
    const ws: Workspace = { id, name, folders, createdAt: Date.now() };
    this.workspaces.set(id, ws);
    return ws;
  }

  attachFolder(workspaceId: string, folder: { path: string; alias?: string; host?: string; role?: "companion" | "readonly" }): WorkspaceFolder {
    const ws = this.workspaces.get(workspaceId);
    if (!ws) throw new Error(`Unknown workspace ${workspaceId}`);
    const abs = resolve(folder.path);
    const alias = (folder.alias || basename(abs)).toLowerCase().replace(/[^a-z0-9_-]/g, "-");
    if (ws.folders.some((f) => f.alias === alias)) throw new Error(`Folder alias "${alias}" already exists in workspace`);
    const added: WorkspaceFolder = {
      alias,
      host: folder.host ?? "local",
      path: abs,
      isGit: existsSync(join(abs, ".git")),
      role: folder.role ?? "companion",
    };
    ws.folders.push(added);
    return added;
  }

  /**
   * Resolves a file path strictly jailed to one of the workspace's attached folders.
   * Accepts either explicit `folderAlias` or `<alias>/<relpath>`, preventing path traversal.
   */
  resolveJailedPath(workspaceId: string, relOrAliasedPath: string, folderAlias?: string, write = false): { folder: WorkspaceFolder; fullPath: string } {
    const ws = this.workspaces.get(workspaceId);
    if (!ws) throw new Error(`Unknown workspace ${workspaceId}`);

    let targetFolder = folderAlias ? ws.folders.find((f) => f.alias === folderAlias) : undefined;
    let relPath = relOrAliasedPath;

    if (!targetFolder) {
      const slash = relOrAliasedPath.indexOf("/");
      if (slash > 0) {
        const prefix = relOrAliasedPath.slice(0, slash);
        const byPrefix = ws.folders.find((f) => f.alias === prefix);
        if (byPrefix) {
          targetFolder = byPrefix;
          relPath = relOrAliasedPath.slice(slash + 1);
        }
      }
    }
    if (!targetFolder) targetFolder = ws.folders.find((f) => f.role === "primary") ?? ws.folders[0]!;
    if (write && targetFolder.role === "readonly") {
      throw new Error(`Write refused: folder "${targetFolder.alias}" is attached read-only.`);
    }
    const root = resolve(targetFolder.path);
    const fullPath = resolve(root, relPath);
    const rel = relative(root, fullPath);
    if (rel.startsWith("..") || rel.includes("../") || fullPath !== root && !fullPath.startsWith(`${root}/`)) {
      throw new Error(`Path traversal refused: "${relOrAliasedPath}" escapes "${targetFolder.alias}"`);
    }
    return { folder: targetFolder, fullPath };
  }

  readFile(workspaceId: string, path: string, folderAlias?: string): string {
    const { fullPath } = this.resolveJailedPath(workspaceId, path, folderAlias, false);
    return readFileSync(fullPath, "utf8");
  }

  writeFile(workspaceId: string, path: string, content: string, folderAlias?: string): string {
    const { fullPath, folder } = this.resolveJailedPath(workspaceId, path, folderAlias, true);
    mkdirSync(resolve(fullPath, ".."), { recursive: true });
    writeFileSync(fullPath, content, "utf8");
    return `${folder.alias}/${relative(folder.path, fullPath)}`;
  }

  browseLocal(dirPath: string): { path: string; parent: string | null; git: boolean; dirs: Array<{ name: string; git: boolean }> } {
    const abs = resolve(dirPath);
    const entries = readdirSync(abs, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => ({ name: e.name, git: existsSync(join(abs, e.name, ".git")) }))
      .sort((a, b) => Number(a.name.startsWith(".")) - Number(b.name.startsWith(".")) || a.name.localeCompare(b.name))
      .slice(0, 300);
    const parent = abs === "/" ? null : resolve(abs, "..");
    return { path: abs, parent, git: existsSync(join(abs, ".git")), dirs: entries };
  }

  /** Lists a directory with Git branch/dirty metadata and marks which child folders are Git repos. */
  async exploreTree(dirPath: string): Promise<{
    path: string;
    parent: string;
    isGit: boolean;
    branch: string;
    dirtyCount: number;
    entries: Array<{ name: string; path: string; kind: "dir" | "file"; size: number; isGit: boolean }>;
  }> {
    const raw = dirPath.trim();
    const target = !raw || raw === "~" ? homedir() : raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : raw;
    const abs = resolve(target);
    const parent = abs === "/" ? "" : resolve(abs, "..");
    const isGit = existsSync(join(abs, ".git"));
    let branch = "";
    let dirtyCount = 0;
    if (isGit) {
      try {
        const bProc = Bun.spawn(["git", "-C", abs, "rev-parse", "--abbrev-ref", "HEAD"], { stdout: "pipe", stderr: "pipe" });
        branch = (await new Response(bProc.stdout).text()).trim();
        await bProc.exited;
        const sProc = Bun.spawn(["git", "-C", abs, "status", "--porcelain"], { stdout: "pipe", stderr: "pipe" });
        const stTxt = await new Response(sProc.stdout).text();
        await sProc.exited;
        dirtyCount = stTxt.split("\n").map((l) => l.trim()).filter(Boolean).length;
      } catch {
        // ignore git errors
      }
    }
    const rawEntries = readdirSync(abs, { withFileTypes: true })
      .filter((e) => e.name !== ".git" && e.name !== ".DS_Store")
      .map((e) => {
        const full = join(abs, e.name);
        const isDir = e.isDirectory();
        return {
          name: e.name,
          path: full,
          kind: (isDir ? "dir" : "file") as "dir" | "file",
          size: isDir ? 0 : WorkspaceManager.fileSizeSafe(full),
          isGit: isDir ? existsSync(join(full, ".git")) : false,
        };
      })
      .sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
        if (a.name.startsWith(".") !== b.name.startsWith(".")) return a.name.startsWith(".") ? 1 : -1;
        return a.name.localeCompare(b.name);
      })
      .slice(0, 250);
    return { path: abs, parent, isGit, branch, dirtyCount, entries: rawEntries };
  }

  /** Summarizes git status across every attached git repo in a multi-folder workspace. */
  async multiRepoStatus(workspaceId: string): Promise<Array<{ alias: string; path: string; isGit: boolean; dirtyFiles: string[] }>> {
    const ws = this.workspaces.get(workspaceId);
    if (!ws) throw new Error(`Unknown workspace ${workspaceId}`);
    const out: Array<{ alias: string; path: string; isGit: boolean; dirtyFiles: string[] }> = [];
    for (const f of ws.folders) {
      if (!f.isGit) {
        out.push({ alias: f.alias, path: f.path, isGit: false, dirtyFiles: [] });
        continue;
      }
      const proc = Bun.spawn(["git", "-C", f.path, "status", "--porcelain"], { stdout: "pipe", stderr: "pipe" });
      const stdout = await new Response(proc.stdout).text();
      await proc.exited;
      const dirtyFiles = stdout.split("\n").map((l) => l.trim()).filter(Boolean);
      out.push({ alias: f.alias, path: f.path, isGit: true, dirtyFiles });
    }
    return out;
  }

  static fileSizeSafe(path: string): number {
    try {
      return statSync(path).size;
    } catch {
      return 0;
    }
  }

  /**
   * Deeply inspects 1..N folders so the Climb Architect can see available scripts,
   * build systems, benchmarks, candidate protected paths, docs, and host CLI/GPU tools
   * without guessing.
   */
  async inspectFolders(
    folders: Array<{ alias: string; path: string; role?: string }>,
    scrub: (s: string) => string = (s) => s,
  ): Promise<{
    scannedAt: number;
    hostTools: string[];
    gpuInfo: string;
    folders: Array<{
      alias: string;
      path: string;
      role: string;
      exists: boolean;
      isGit: boolean;
      languages: string[];
      tree: string[];
      commands: Array<{ source: string; name: string; command: string }>;
      candidateProtectedPaths: string[];
      files: Array<{ path: string; excerpt: string }>;
    }>;
  }> {
    const SKIP = new Set([".git", "node_modules", "target", ".venv", "venv", "__pycache__", "dist", "build", ".next", ".turbo", ".cache"]);
    const probeBins = [
      "git", "bun", "node", "cargo", "rustc", "python3", "pytest", "uv", "make", "just",
      "hyperfine", "perf", "flamegraph", "nvidia-smi", "ncu", "nsys", "nvcc", "rocminfo",
      "docker", "ssh", "modal", "nebius", "sf", "runpodctl", "aws", "gh",
    ];
    const hostTools: string[] = [];
    for (const bin of probeBins) {
      if (Bun.which(bin)) hostTools.push(bin);
    }
    let gpuInfo = "";
    if (hostTools.includes("nvidia-smi")) {
      try {
        const proc = Bun.spawn(["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader"], { stdout: "pipe", stderr: "pipe" });
        const txt = (await new Response(proc.stdout).text()).trim();
        await proc.exited;
        if (txt) gpuInfo = txt.split("\n").slice(0, 8).join("; ");
      } catch {
        // ignore
      }
    }

    const outFolders = folders.map((f) => {
      const abs = resolve(f.path);
      const role = f.role ?? "primary";
      if (!existsSync(abs)) {
        return { alias: f.alias, path: abs, role, exists: false, isGit: false, languages: [], tree: [], commands: [], candidateProtectedPaths: [], files: [] };
      }
      const isGit = existsSync(join(abs, ".git"));
      const tree: string[] = [];
      const languages = new Set<string>();
      const commands: Array<{ source: string; name: string; command: string }> = [];
      const candidateProtectedPaths: string[] = [];
      const files: Array<{ path: string; excerpt: string }> = [];

      const safeRead = (full: string, maxBytes = 2400): string => {
        try {
          const st = statSync(full);
          if (!st.isFile() || st.size > 512_000) return "";
          return scrub(readFileSync(full, "utf8").slice(0, maxBytes));
        } catch {
          return "";
        }
      };

      const walk = (dir: string, relPrefix: string, depth: number) => {
        if (depth > 2 || tree.length >= 120) return;
        let entries;
        try {
          entries = readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
        for (const e of entries) {
          if (SKIP.has(e.name) || tree.length >= 120) continue;
          const rel = relPrefix ? `${relPrefix}/${e.name}` : e.name;
          const full = join(dir, e.name);
          if (e.isDirectory()) {
            tree.push(`${rel}/`);
            if (/^(harness|eval|evals|goldens|tests\/goldens|benchmarks?)$/i.test(rel) || /golden/i.test(e.name)) {
              candidateProtectedPaths.push(rel);
            }
            walk(full, rel, depth + 1);
          } else {
            tree.push(rel);
            if (e.name.endsWith(".rs")) languages.add("Rust");
            else if (e.name.endsWith(".cu") || e.name.endsWith(".cuh") || e.name.endsWith(".ptx")) languages.add("CUDA/PTX");
            else if (e.name.endsWith(".py")) languages.add("Python");
            else if (e.name.endsWith(".ts") || e.name.endsWith(".tsx")) languages.add("TypeScript");
            else if (e.name.endsWith(".mote")) languages.add("Mote");
            else if (e.name.endsWith(".go")) languages.add("Go");
            else if (e.name.endsWith(".cpp") || e.name.endsWith(".cc") || e.name.endsWith(".h")) languages.add("C++");

            // Discover runnable scripts in scripts/, harness/, bench/, eval/
            if (/^(scripts|harness|bench|benchmarks|eval|evals|tools)\//.test(rel) && /\.(sh|py|ts|mjs|js)$/.test(e.name)) {
              const runner = e.name.endsWith(".py") ? "python3" : (e.name.endsWith(".ts") ? "bun run" : "bash");
              commands.push({ source: "script", name: rel, command: `${runner} ${rel}` });
              if (files.length < 16) {
                const ex = safeRead(full, 1200);
                if (ex) files.push({ path: `${f.alias}/${rel}`, excerpt: ex });
              }
            }
          }
        }
      };

      walk(abs, "", 0);

      // Parse package.json scripts
      const pkgPath = join(abs, "package.json");
      if (existsSync(pkgPath)) {
        languages.add("JS/TS");
        const txt = safeRead(pkgPath, 4000);
        if (txt) {
          files.push({ path: `${f.alias}/package.json`, excerpt: txt });
          try {
            const pkg = JSON.parse(txt) as { scripts?: Record<string, string> };
            for (const [k, v] of Object.entries(pkg.scripts ?? {})) {
              commands.push({ source: "package.json", name: k, command: `bun run ${k}  # ${v.slice(0, 80)}` });
            }
          } catch {
            // ignore
          }
        }
      }

      // Parse Cargo.toml
      const cargoPath = join(abs, "Cargo.toml");
      if (existsSync(cargoPath)) {
        languages.add("Rust");
        const txt = safeRead(cargoPath, 3000);
        if (txt) {
          files.push({ path: `${f.alias}/Cargo.toml`, excerpt: txt });
          commands.push({ source: "Cargo.toml", name: "check+test", command: "cargo check && cargo test" });
          if (txt.includes("[[bench]]") || existsSync(join(abs, "benches"))) {
            commands.push({ source: "Cargo.toml", name: "bench", command: "cargo bench" });
          }
        }
      }

      // Parse Makefile / justfile targets
      for (const mf of ["Makefile", "justfile"]) {
        const mp = join(abs, mf);
        if (!existsSync(mp)) continue;
        const txt = safeRead(mp, 3000);
        if (!txt) continue;
        files.push({ path: `${f.alias}/${mf}`, excerpt: txt });
        const prefix = mf === "Makefile" ? "make" : "just";
        for (const line of txt.split("\n")) {
          const m = line.match(/^([a-zA-Z0-9_-]+)\s*:/);
          if (m && !m[1]!.startsWith(".") && m[1] !== "PHONY") {
            commands.push({ source: mf, name: m[1]!, command: `${prefix} ${m[1]!}` });
          }
        }
      }

      // Parse pyproject.toml & README / PLAN docs
      for (const doc of ["pyproject.toml", "README.md", "CLAUDE.md", "PLAN.md"]) {
        const dp = join(abs, doc);
        if (!existsSync(dp)) continue;
        if (doc === "pyproject.toml") {
          languages.add("Python");
          commands.push({ source: "pyproject.toml", name: "pytest", command: "pytest" });
        }
        const txt = safeRead(dp, 2400);
        if (txt) files.push({ path: `${f.alias}/${doc}`, excerpt: txt });
      }

      return {
        alias: f.alias,
        path: abs,
        role,
        exists: true,
        isGit,
        languages: [...languages],
        tree: tree.slice(0, 100),
        commands: commands.slice(0, 40),
        candidateProtectedPaths: [...new Set(candidateProtectedPaths)],
        files: files.slice(0, 18),
      };
    });

    return { scannedAt: Date.now(), hostTools, gpuInfo, folders: outFolders };
  }
}
