import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const rendererPath = fileURLToPath(new URL("../../python/report_renderer.py", import.meta.url));
const MAX_RENDERER_OUTPUT = 12 * 1024 * 1024;
const RENDER_TIMEOUT_MS = 45_000;

export async function renderDocumentPdf(title: string, content: string, reportDate: string) {
  return renderWithReportLab({ mode: "document", title, content, reportDate });
}

export async function renderResearchPdf(title: string, research: unknown, reportDate: string) {
  return renderWithReportLab({ mode: "research", title, research, reportDate });
}

async function renderWithReportLab(payload: Record<string, unknown>) {
  const executable = process.env.JARVIS_PYTHON?.trim() || "python";
  const child = spawn(executable, [rendererPath], {
    shell: false,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"]
  });

  return new Promise<Buffer>((resolve, reject) => {
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutSize = 0;
    let stderrSize = 0;
    let settled = false;
    const timeout = setTimeout(() => {
      child.kill();
      finish(new Error("The ReportLab renderer timed out."));
    }, RENDER_TIMEOUT_MS);

    const finish = (error?: Error, result?: Buffer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error) reject(error);
      else if (result) resolve(result);
      else reject(new Error("The ReportLab renderer returned no PDF."));
    };

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutSize += chunk.length;
      if (stdoutSize > MAX_RENDERER_OUTPUT) {
        child.kill();
        finish(new Error("The ReportLab renderer output exceeded the allowed size."));
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrSize >= 4096) return;
      const bounded = chunk.subarray(0, 4096 - stderrSize);
      stderrSize += bounded.length;
      stderr.push(bounded);
    });
    child.once("error", (error) => {
      finish(new Error(`Unable to start the ReportLab renderer: ${error.message}`));
    });
    child.once("close", (code) => {
      if (settled) return;
      if (code !== 0) {
        const detail = Buffer.concat(stderr).toString("utf8").trim();
        finish(new Error(detail || `The ReportLab renderer exited with code ${code ?? "unknown"}.`));
        return;
      }

      try {
        const response = JSON.parse(Buffer.concat(stdout).toString("utf8")) as { pdfBase64?: unknown };
        if (typeof response.pdfBase64 !== "string" || response.pdfBase64.length > MAX_RENDERER_OUTPUT) {
          throw new Error("The ReportLab renderer returned an invalid PDF payload.");
        }
        const pdf = Buffer.from(response.pdfBase64, "base64");
        if (pdf.subarray(0, 8).toString("ascii") !== "%PDF-1.4" || pdf.length < 100) {
          throw new Error("The ReportLab renderer returned an invalid PDF file.");
        }
        finish(undefined, pdf);
      } catch (error) {
        finish(error instanceof Error ? error : new Error("The ReportLab renderer returned invalid output."));
      }
    });
    child.stdin.once("error", (error) => {
      if (!settled) finish(new Error(`Unable to send report data to the ReportLab renderer: ${error.message}`));
    });
    child.stdin.end(JSON.stringify(payload));
  });
}
