import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { DocumentExtractionService, listWorkspaceFiles } from "./documents/document-extraction-service.mjs";
import { clampDocumentLimits } from "./documents/limits.mjs";
import { FILE_LIMITS } from "./documents/file-limits.mjs";
import { SpreadsheetService } from "./spreadsheets/spreadsheet-service.mjs";
import { WordprocessingService } from "./wordprocessing/wordprocessing-service.mjs";
import { FileIngestionService, WorkspaceFileOpener, WorkspaceManager } from "./workspace.mjs";
import { computeWorkspaceTextDiff, runNetworkLabSimulation, runRocketSimulation } from "./workspace/snn-lab-tools.mjs";
import { fetchPublicText } from "./workspace/workspace-url-fetch.mjs";

const anchor = process.env.SNN_DSH_PLUGIN_RESOLVE_FROM;
if (!anchor) throw new Error("SNN_DSH_PLUGIN_RESOLVE_FROM is required for SNN workspace tools bridge");
const requireFromDsh = createRequire(anchor);
const { defineTool } = await import(pathToFileURL(requireFromDsh.resolve("@deepseek-ai/dsh-tools")).href);

export const name = "snn-workspace-tools";
export const inject = ["tools"];

function textOutput(_args, value) {
  return [{ type: "text", text: value }];
}

function prefixedCode(error, prefix, fallback) {
  const code = error?.code;
  if (typeof code === "string") {
    if (code.startsWith(prefix)) return new Error(code);
    if (code === "AGENT_WORKSPACE_QUOTA_EXCEEDED" || code === "AGENT_FILE_TOO_LARGE" || code === "AGENT_FILE_BUSY") {
      return new Error(code);
    }
    if (code === "AGENT_FILE_STALE") return new Error(`${prefix}STALE_VERSION`);
  }
  return new Error(fallback);
}

/** Registers all bounded SNN workspace, document, spreadsheet, Word, fetch, and lab tools in one Cordis plugin. */
export function apply(ctx, config = {}) {
  const root = config.workspaceRoot;
  if (typeof root !== "string" || root.length === 0) throw new Error("SNN workspace root is required");

  const manager = new WorkspaceManager();
  const workspacePromise = manager.register(root);
  const workspaceId = async () => (await workspacePromise).id;

  const documentLimits = clampDocumentLimits(config.documentLimits);
  const maxTotalBytes = Number.isSafeInteger(config.maxTotalBytes) && config.maxTotalBytes > 0
    ? config.maxTotalBytes
    : FILE_LIMITS.workspaceQuotaBytes;
  const documents = new DocumentExtractionService({ workspaceRoot: root, limits: documentLimits });
  const opener = new WorkspaceFileOpener({ root, documents });
  const files = new FileIngestionService({ workspaceManager: manager, maxUploadBytes: documentLimits.maxDocumentBytes, maxTotalBytes });
  const spreadsheets = new SpreadsheetService({ fileIngestionService: files });
  const word = new WordprocessingService({ fileIngestionService: files });

  const register = (def) => ctx.tools.register(defineTool({ output: { schema: { type: "string" }, render: textOutput }, ...def }));

  register({
    name: "workspace.list",
    description: "List the files currently uploaded to the assigned SNN workspace. Returns each file's id, name, virtual path, size, kind, content type, updatedAt, and access mode (text-read, document-extract, or unsupported). Use it to discover which files exist before opening, reading, or editing. It takes no arguments, never accepts a path, and never lists other workspaces or server internals.",
    parameters: {},
    async execute() {
      try {
        const files = await listWorkspaceFiles(root);
        return JSON.stringify({ count: files.length, files });
      }
      catch (error) { throw prefixedCode(error, "AGENT_DOCUMENT_", "AGENT_DOCUMENT_INVALID"); }
    },
  });

  register({
    name: "workspace.read",
    description: "Read a UTF-8 text file inside the assigned SNN workspace.",
    parameters: { file_path: { type: "string", required: true, description: "Relative path inside the assigned workspace." } },
    async execute(args) {
      try { return await manager.readText(await workspaceId(), args.file_path); }
      catch { throw new Error("SNN_WORKSPACE_READ_DENIED"); }
    },
  });

  register({
    name: "workspace.extract",
    description: "Extract bounded text from an uploaded PDF, DOCX, or XLSX document stored in the assigned SNN workspace.",
    parameters: { file_id: { type: "string", required: true, description: "Server-assigned file id of the uploaded document." } },
    async execute(args) {
      try { return await documents.extract(typeof args?.file_id === "string" ? args.file_id : ""); }
      catch (error) { throw prefixedCode(error, "AGENT_DOCUMENT_", "AGENT_DOCUMENT_INVALID"); }
    },
  });

  register({
    name: "workspace.open",
    description: "Open an attached or uploaded workspace file by its server-assigned file id.",
    parameters: { file_id: { type: "string", required: true, description: "Server-assigned file id of the attached or uploaded file." } },
    async execute(args) {
      try { return await opener.open(typeof args?.file_id === "string" ? args.file_id : ""); }
      catch (error) { throw prefixedCode(error, "AGENT_DOCUMENT_", "AGENT_DOCUMENT_INVALID"); }
    },
  });

  register({
    name: "workspace.fetch",
    description: "Fetch a known public http(s) URL and return up to 200KB of text plus the final URL. Private and internal addresses are rejected. It does not search the web.",
    parameters: { url: { type: "string", required: true, description: "Absolute http or https URL of the public web page to fetch." } },
    async execute(args) {
      try {
        const result = await fetchPublicText(typeof args?.url === "string" ? args.url : "", { allowPrivateNetworks: config.fetchAllowPrivate === true });
        return [
          `<source>${result.finalUrl}</source>`,
          `<status>${result.status}</status>`,
          `<content-type>${result.contentType}</content-type>`,
          `<bytes>${result.bytes}</bytes>`,
          "<content>",
          result.text,
          "</content>",
        ].join("\n");
      } catch (error) {
        throw prefixedCode(error, "WORKSPACE_FETCH_", "WORKSPACE_FETCH_NETWORK_ERROR");
      }
    },
  });

  register({
    name: "workspace.spreadsheet.inspect",
    description: "Inspect an uploaded XLSX workbook. Omit sheet to discover worksheet names; then select a sheet. Returns version, headers, row facts and cell addresses/values/formulas in range (default A1:L20, at most 400 positions). Request successive ranges to read a whole column. Optional column/equals finds exact rows. Never modifies the workbook.",
    parameters: {
      file_id: { type: "string", required: true, description: "Server-assigned XLSX file id from the current Workspace." },
      sheet: { type: "string", description: "Exact worksheet name. Omit to discover names in a multi-sheet workbook, or to read the only worksheet." },
      column: { type: "string", description: "Exact header name to match. Provide together with equals." },
      equals: { type: "string", description: "Exact cell value to match under column. Provide together with column." },
      range: { type: "string", description: "Cell range to inspect, e.g. B1:B100 or A1:D20. At most 400 positions; use successive ranges for larger columns." },
    },
    async execute(args) {
      try {
        const hasColumn = typeof args?.column === "string";
        const hasEquals = typeof args?.equals === "string";
        if (hasColumn !== hasEquals) throw Object.assign(new Error("invalid"), { code: "AGENT_SPREADSHEET_INVALID_REQUEST" });
        return JSON.stringify(await spreadsheets.inspect({
          workspaceId: await workspaceId(),
          fileId: typeof args?.file_id === "string" ? args.file_id : "",
          sheet: args?.sheet,
          range: args?.range,
          find: hasColumn ? { column: args.column, equals: args.equals } : undefined,
        }));
      } catch (error) { throw prefixedCode(error, "AGENT_SPREADSHEET_", "AGENT_SPREADSHEET_INVALID_WORKBOOK"); }
    },
  });

  register({
    name: "workspace.spreadsheet.patch",
    description: "Modify an uploaded XLSX after inspect, using its exact version and sheet. operation updateCells changes up to 100 existing value cells using edits_json; it preserves formula cells, styles and other workbook parts. Formula cells cannot be overwritten. Values are literal strings/numbers/booleans/null, never executable formulas. Excel must recalculate formulas when opening the result. operation deleteRows (legacy default) deletes one exact column/equals match. Re-inspect to verify; use the returned new version for subsequent batches.",
    parameters: {
      file_id: { type: "string", required: true, description: "Server-assigned XLSX file id from the current Workspace." },
      expected_version: { type: "string", required: true, description: "Exact version returned by workspace.spreadsheet.inspect." },
      sheet: { type: "string", required: true, description: "Exact worksheet name returned by inspect." },
      operation: { type: "string", description: "updateCells to edit values, or deleteRows to remove an exact row. Defaults to deleteRows for compatibility." },
      edits_json: { type: "string", description: 'For updateCells: JSON array, e.g. [{"cell":"B2","value":42},{"cell":"B3","value":"已完成"}]. Max 100 existing cells per batch. Do not include formula cells.' },
      column: { type: "string", description: "For deleteRows: exact header name used by inspect." },
      equals: { type: "string", description: "For deleteRows: exact cell value matching exactly one data row." },
    },
    async execute(args) {
      try {
        if (args?.operation === "updateCells") {
          if (typeof args.edits_json !== "string" || args.edits_json.length > 1_100_000) throw Object.assign(new Error("invalid"), { code: "AGENT_SPREADSHEET_INVALID_REQUEST" });
          let edits;
          try { edits = JSON.parse(args.edits_json); } catch { throw Object.assign(new Error("invalid"), { code: "AGENT_SPREADSHEET_INVALID_REQUEST" }); }
          return JSON.stringify(await spreadsheets.updateCells({ workspaceId: await workspaceId(), fileId: args.file_id, expectedVersion: args.expected_version, sheet: args.sheet, edits }));
        }
        if (args?.operation !== undefined && args.operation !== "deleteRows") throw Object.assign(new Error("invalid"), { code: "AGENT_SPREADSHEET_INVALID_REQUEST" });
        return JSON.stringify(await spreadsheets.deleteRows({
          workspaceId: await workspaceId(),
          fileId: typeof args?.file_id === "string" ? args.file_id : "",
          expectedVersion: typeof args?.expected_version === "string" ? args.expected_version : "",
          sheet: args?.sheet,
          match: { column: args?.column, equals: args?.equals },
        }));
      } catch (error) { throw prefixedCode(error, "AGENT_SPREADSHEET_", "AGENT_SPREADSHEET_INVALID_WORKBOOK"); }
    },
  });

  register({
    name: "workspace.word.inspect",
    description: "Inspect an uploaded DOCX by file_id. Returns version, a bounded preview and paginated paragraphs with paragraph indexes. Read all pages with offset/nextOffset before polishing a long document; never treat a truncated preview as the full document. Exact find counts matches across styled runs within each paragraph. Does not modify the document.",
    parameters: {
      file_id: { type: "string", required: true, description: "Server-assigned DOCX file id from the current Workspace." },
      find: { type: "string", description: "Exact text to locate within one paragraph; it may span styled runs." },
      offset: { type: "number", description: "Zero-based text-paragraph offset, default 0. Use nextOffset from the preceding page." },
      limit: { type: "number", description: "Paragraphs per page, 1 to 20, default 10. Output is also bounded by text length." },
    },
    async execute(args) {
      try {
        const find = typeof args?.find === "string" && args.find.length > 0 ? args.find : undefined;
        return JSON.stringify(await word.inspect({
          workspaceId: await workspaceId(),
          fileId: typeof args?.file_id === "string" ? args.file_id : "",
          find,
          offset: args?.offset,
          limit: args?.limit,
        }));
      } catch (error) { throw prefixedCode(error, "AGENT_WORD_", "AGENT_WORD_INVALID_DOCUMENT"); }
    },
  });

  register({
    name: "workspace.word.patch",
    description: "Replace exact text within one DOCX paragraph, including text split across styled runs. Use the version from inspect or the last successful patch. Optional paragraph scopes repeated text to one inspected paragraph. Default requires one match; replace_all replaces all scoped matches. Keep paragraph, table and run properties; unchanged prefix/suffix retain their styles, changed text inherits its insertion run style. For polishing, prefer small phrase edits to retain mixed emphasis. No new paragraphs, layout editing, legacy DOC, headers or footers. Never guess a version; re-inspect to verify.",
    parameters: {
      file_id: { type: "string", required: true, description: "Server-assigned DOCX file id from the current Workspace." },
      expected_version: { type: "string", required: true, description: "Exact version returned by workspace.word.inspect." },
      find: { type: "string", required: true, description: "Exact text to replace within one paragraph, up to 16000 characters. It may span styled runs." },
      replace: { type: "string", required: true, description: "Replacement text. May be empty to delete the matched text." },
      replace_all: { type: "boolean", description: "Replace every occurrence instead of requiring exactly one. Defaults to false." },
      paragraph: { type: "number", description: "Optional zero-based paragraph index returned by inspect, to disambiguate repeated text." },
    },
    async execute(args) {
      try {
        return JSON.stringify(await word.replaceText({
          workspaceId: await workspaceId(),
          fileId: typeof args?.file_id === "string" ? args.file_id : "",
          expectedVersion: typeof args?.expected_version === "string" ? args.expected_version : "",
          find: typeof args?.find === "string" ? args.find : "",
          replace: typeof args?.replace === "string" ? args.replace : "",
          replaceAll: args?.replace_all ?? false,
          paragraph: args?.paragraph,
        }));
      } catch (error) { throw prefixedCode(error, "AGENT_WORD_", "AGENT_WORD_INVALID_DOCUMENT"); }
    },
  });

  register({
    name: "snn.sim.rocket",
    description: "Run the real SNN Rocket landing physics simulation (DT=0.01s, gravity 9.81 m/s^2, dry mass 10kg, max thrust 300N). Supports strategies: 'energy_ppo' (real trained PPO weights), 'energy_brake', or 'constant_throttle'. Returns terminal velocity, fuel consumption, first burn altitude, outcome, and trajectory keyframes.",
    parameters: {
      initial_height: { type: "number", description: "Initial altitude in meters (10 to 120, default 50)." },
      initial_fuel: { type: "number", description: "Initial fuel mass in kg (0.5 to 10, default 5)." },
      strategy: { type: "string", description: "Control strategy: 'energy_ppo', 'energy_brake', or 'constant_throttle'." },
      constant_throttle: { type: "number", description: "Throttle in [0, 1] when strategy is 'constant_throttle'." },
    },
    async execute(args) {
      return JSON.stringify(await runRocketSimulation(args), null, 2);
    },
  });

  register({
    name: "snn.lab.network",
    description: "Run a deterministic 2->3->1 neural network classification and gradient descent simulation on 'linear' or 'xor' datasets with 'relu', 'tanh', or 'linear' activation. Returns initial and final cross-entropy loss, accuracy, and sample predictions.",
    parameters: {
      dataset: { type: "string", description: "Dataset id: 'xor' or 'linear' (default 'xor')." },
      activation: { type: "string", description: "Hidden activation: 'relu', 'tanh', or 'linear' (default 'relu')." },
      steps: { type: "number", description: "Gradient descent steps to run (0 to 400, default 120)." },
      learning_rate: { type: "number", description: "Learning rate (0.01 to 1.0, default 0.25)." },
    },
    async execute(args) {
      return JSON.stringify(runNetworkLabSimulation(args), null, 2);
    },
  });

  register({
    name: "workspace.diff",
    description: "Compare two UTF-8 text files in the assigned SNN workspace (file_path and compare_file_path) or compare a workspace text file against proposed_content, returning a structured line-by-line diff summary.",
    parameters: {
      file_path: { type: "string", required: true, description: "Relative path of the base text file inside the assigned workspace." },
      compare_file_path: { type: "string", description: "Optional relative path of a second workspace text file to compare against." },
      proposed_content: { type: "string", description: "Optional proposed new text content to diff against file_path." },
    },
    async execute(args) {
      try {
        const id = await workspaceId();
        const beforeText = await manager.readText(id, args.file_path);
        const afterText = typeof args.proposed_content === "string"
          ? args.proposed_content
          : typeof args.compare_file_path === "string" && args.compare_file_path.trim()
            ? await manager.readText(id, args.compare_file_path)
            : beforeText;
        return JSON.stringify(computeWorkspaceTextDiff(beforeText, afterText, {
          labelA: args.file_path,
          labelB: typeof args.compare_file_path === "string" && args.compare_file_path.trim() ? args.compare_file_path : `${args.file_path} (proposed)`,
        }), null, 2);
      } catch {
        throw new Error("SNN_WORKSPACE_DIFF_DENIED");
      }
    },
  });
}
