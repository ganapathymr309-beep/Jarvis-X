import { readdir, realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";

export type FileSearchRequest = {
  query: string;
  extension?: string;
  maxResults?: number;
  recentOnly?: boolean;
  folderPath?: string;
  modifiedAfter?: string;
  modifiedBefore?: string;
};

export function isSupportedFileExtension(extension: string) {
  return SUPPORTED_EXTENSIONS.has(extension.toLowerCase());
}

export type FileSearchResult = {
  name: string;
  path: string;
  extension: string;
  sizeBytes: number;
  modifiedAt: string;
  folderPath: string;
  relativePath: string;
};

export type FileSearchResponse = {
  results: FileSearchResult[];
  warnings: string[];
  cancelled: boolean;
  scannedFiles: number;
  scanLimitReached: boolean;
};

const SUPPORTED_EXTENSIONS = new Set([
  ".pdf", ".docx", ".xlsx", ".pptx", ".txt", ".py", ".js", ".ts", ".tsx", ".html", ".css",
  ".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".svg", ".csv", ".json", ".md"
]);
const SKIPPED_DIRECTORIES = new Set(["node_modules", ".git", ".venv", "__pycache__", ".cache", "AppData"]);
const MAX_SCANNED_FILES = 20_000;
const MAX_VISITED_DIRECTORIES = 4_000;

export async function searchApprovedFiles(
  request: FileSearchRequest,
  approvedDirectories: string[],
  signal?: AbortSignal
): Promise<FileSearchResponse> {
  const query = request.query.trim().toLowerCase();
  const extension = request.extension?.trim().toLowerCase();
  const maxResults = Math.max(1, Math.min(50, request.maxResults ?? 20));
  const results: FileSearchResult[] = [];
  const warnings: string[] = [];
  let scannedFiles = 0;
  let visitedDirectories = 0;
  let scanLimitReached = false;
  const canonicalRoots = request.folderPath
    ? [await resolveApprovedFolder(request.folderPath, approvedDirectories)]
    : await Promise.all(approvedDirectories.map(async (root) => {
      try {
        return await realpath(resolve(root));
      } catch (error) {
        warnings.push(`${root}: ${error instanceof Error ? error.message : "Folder unavailable."}`);
        return undefined;
      }
    })).then((roots) => roots.filter((root): root is string => Boolean(root)));
  const modifiedAfter = request.modifiedAfter ? Date.parse(request.modifiedAfter) : undefined;
  const modifiedBefore = request.modifiedBefore ? Date.parse(request.modifiedBefore) : undefined;
  if (modifiedAfter !== undefined && Number.isNaN(modifiedAfter)) throw new Error("modifiedAfter is not a valid date.");
  if (modifiedBefore !== undefined && Number.isNaN(modifiedBefore)) throw new Error("modifiedBefore is not a valid date.");

  const visit = async (directory: string, root: string, depth: number) => {
    signal?.throwIfAborted();
    if (depth > 8 || results.length >= maxResults || scanLimitReached) return;
    visitedDirectories += 1;
    if (visitedDirectories > MAX_VISITED_DIRECTORIES) {
      scanLimitReached = true;
      warnings.push("Search stopped after visiting 4,000 directories.");
      return;
    }
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      warnings.push(`${directory}: ${error instanceof Error ? error.message : "Folder inaccessible."}`);
      return;
    }
    for (const entry of entries) {
      signal?.throwIfAborted();
      if (entry.name.startsWith(".")) continue;
      const entryPath = resolve(directory, entry.name);
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          isFile = (await stat(entryPath)).isFile();
        } catch {
          warnings.push(`${entryPath}: Link target unavailable.`);
          continue;
        }
      }
      if (entry.isDirectory()) {
        if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
        await visit(entryPath, root, depth + 1);
      } else if (isFile) {
        scannedFiles += 1;
        if (scannedFiles > MAX_SCANNED_FILES) {
          scanLimitReached = true;
          warnings.push("Search stopped after scanning 20,000 files.");
          return;
        }
        const fileExtension = extname(entry.name).toLowerCase();
        if (!SUPPORTED_EXTENSIONS.has(fileExtension)) continue;
        if (extension && fileExtension !== (extension.startsWith(".") ? extension : `.${extension}`)) continue;
        if (query && !entry.name.toLowerCase().includes(query)) continue;
        const canonicalFile = await realpath(entryPath);
        const pathFromRoot = relative(root, canonicalFile);
        if (pathFromRoot === ".." || pathFromRoot.startsWith(`..${sep}`) || isAbsolute(pathFromRoot)) continue;
        const metadata = await stat(canonicalFile);
        if (request.recentOnly && Date.now() - metadata.mtimeMs > 30 * 24 * 60 * 60 * 1000) continue;
        if (modifiedAfter !== undefined && metadata.mtimeMs < modifiedAfter) continue;
        if (modifiedBefore !== undefined && metadata.mtimeMs > modifiedBefore) continue;
        results.push({
          name: entry.name,
          path: canonicalFile,
          extension: fileExtension,
          sizeBytes: metadata.size,
          modifiedAt: metadata.mtime.toISOString(),
          folderPath: root,
          relativePath: pathFromRoot.split(sep).join("/")
        });
      }
      if (results.length >= maxResults) return;
    }
  };

  for (const root of canonicalRoots) {
    await visit(root, root, 0);
    if (results.length >= maxResults) break;
  }
  return {
    results: results.sort((left, right) => right.modifiedAt.localeCompare(left.modifiedAt)).slice(0, maxResults),
    warnings,
    cancelled: false,
    scannedFiles,
    scanLimitReached
  };
}

export async function resolveApprovedFolder(folderPath: string, approvedDirectories: string[]) {
  if (!isAbsolute(folderPath)) throw new Error("A full folder path is required.");
  const canonicalFolder = await realpath(resolve(folderPath));
  const metadata = await stat(canonicalFolder);
  if (!metadata.isDirectory()) throw new Error("The selected path is not a folder.");
  for (const root of approvedDirectories) {
    const canonicalRoot = await realpath(resolve(root));
    const pathFromRoot = relative(canonicalRoot, canonicalFolder);
    if (pathFromRoot !== ".." && !pathFromRoot.startsWith(`..${sep}`) && !isAbsolute(pathFromRoot)) {
      return canonicalFolder;
    }
  }
  throw new Error("The folder is outside approved folders.");
}

export async function resolveApprovedFile(filePath: string, approvedDirectories: string[]) {
  if (!isAbsolute(filePath)) throw new Error("A full file path is required.");
  const canonicalFile = await realpath(resolve(filePath));
  const metadata = await stat(canonicalFile);
  if (!metadata.isFile()) throw new Error("The selected path is not a file.");
  for (const root of approvedDirectories) {
    const canonicalRoot = await realpath(resolve(root));
    const pathFromRoot = relative(canonicalRoot, canonicalFile);
    if (pathFromRoot !== ".." && !pathFromRoot.startsWith(`..${sep}`) && !isAbsolute(pathFromRoot)) {
      return canonicalFile;
    }
  }
  throw new Error("The file is outside approved folders.");
}
