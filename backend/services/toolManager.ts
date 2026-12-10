import crypto from 'node:crypto';
import { checkTesseractHealth } from '../../services/ocr/index.ts';
import { getDb } from '../database/db.ts';
import { getCapabilitySnapshot } from './capabilityService.ts';
import { detectHardware } from './hardwareService.ts';
import { writeLog } from './logger.ts';
import {
  type DependencyLifecycleState,
  getDependencyState,
  installAptPackagesSerialized,
} from './packageManager.ts';

export type ToolRuntimeStatus =
  | 'available'
  | 'not_installed'
  | 'installing'
  | 'initializing'
  | 'unavailable'
  | 'hardware_insufficient'
  | 'failed'
  | 'disabled';

export interface ToolDefinition {
  id: string;
  name: string;
  displayName: string;
  userDescription: string;
  adminDescription: string;
  capabilityId: string;
  permission: 'user' | 'admin';
  timeoutMs: number;
  inputSchema: Record<string, string>;
  outputSchema: Record<string, string>;
  installationSource: string;
  installMethod: 'builtin' | 'apt' | 'external_model';
  aptPackages?: string[];
  aliases?: string[];
}

export interface ToolStatusView extends ToolDefinition {
  installStatus: 'installed' | 'not_installed' | 'installing' | 'failed';
  runtimeStatus: ToolRuntimeStatus;
  dependencyState: DependencyLifecycleState;
  status: string; // backward-compatible field for existing consumers
  reason: string;
  canAdminInstall: boolean;
  lastHealthCheck: string;
  errorMessage: string | null;
  progressPercent?: number;
}

export const TOOL_REGISTRY: ToolDefinition[] = [
  {
    id: 'calculator',
    name: 'calculator',
    displayName: 'Calculator & Unit Converter',
    userDescription: 'Evaluate arithmetic, percentages, fractions, scientific math, and unit conversions.',
    adminDescription: 'Deterministic recursive-descent math parser (no eval).',
    capabilityId: 'calculator',
    permission: 'user',
    timeoutMs: 3000,
    inputSchema: { expression: 'string' },
    outputSchema: { result: 'number', formattedResult: 'string', method: 'string' },
    installationSource: 'Built-in MoonPro Math Parser',
    installMethod: 'builtin',
  },
  {
    id: 'web_search',
    name: 'web_search',
    displayName: 'Web Research & Citations',
    userDescription: 'Search public web pages, extract readable text, and provide source links.',
    adminDescription: 'SSRF-guarded public DuckDuckGo Lite/HTML + Wikipedia search & webpage extractor via Cheerio.',
    capabilityId: 'web_research',
    permission: 'user',
    timeoutMs: 20000,
    inputSchema: { queryOrUrl: 'string' },
    outputSchema: { sources: 'array' },
    installationSource: 'Built-in SSRF-Safe Web Research Client',
    installMethod: 'builtin',
    aliases: ['web_research'],
  },
  {
    id: 'document_reader',
    name: 'document_reader',
    displayName: 'Document Reader',
    userDescription: 'Read and extract text from PDF, DOCX, XLSX, CSV, JSON, Markdown, and source code files.',
    adminDescription: 'Local document extraction using pdf-parse, mammoth, and SheetJS.',
    capabilityId: 'file_upload',
    permission: 'user',
    timeoutMs: 30000,
    inputSchema: { fileId: 'string' },
    outputSchema: { text: 'string', metadata: 'object' },
    installationSource: 'Built-in Document Parsers (pdf-parse, mammoth, xlsx)',
    installMethod: 'builtin',
    aliases: ['document_processing'],
  },
  {
    id: 'ocr',
    name: 'ocr',
    displayName: 'OCR Image Text Extractor',
    userDescription: 'Extract printed text and screenshot content from uploaded images.',
    adminDescription: 'Tesseract OCR CLI execution (`tesseract`).',
    capabilityId: 'ocr',
    permission: 'user',
    timeoutMs: 25000,
    inputSchema: { fileId: 'string', language: 'string?' },
    outputSchema: { text: 'string', charCount: 'number', lineCount: 'number' },
    installationSource: 'https://github.com/tesseract-ocr/tesseract (Debian APT: tesseract-ocr, tesseract-ocr-eng)',
    installMethod: 'apt',
    aptPackages: ['tesseract-ocr', 'tesseract-ocr-eng'],
  },
  {
    id: 'python_data_analysis',
    name: 'python_data_analysis',
    displayName: 'Data Analysis & Python Sandbox',
    userDescription: 'Profile CSV/Excel datasets, compute statistics, chart distributions, and run safe analytics.',
    adminDescription: 'Isolated `python3 -I` execution with pandas, numpy, matplotlib, and openpyxl.',
    capabilityId: 'data_analysis',
    permission: 'user',
    timeoutMs: 15000,
    inputSchema: { fileId: 'string?', script: 'string?' },
    outputSchema: { summary: 'object', stdout: 'string?', chartSeries: 'array?' },
    installationSource: 'Debian Python 3 Official Packages (python3-pandas, python3-numpy, python3-matplotlib, python3-openpyxl)',
    installMethod: 'apt',
    aptPackages: ['python3-pandas', 'python3-numpy', 'python3-matplotlib', 'python3-openpyxl'],
    aliases: ['data_analysis'],
  },
  {
    id: 'file_generation',
    name: 'file_generation',
    displayName: 'File Generator & Project Packager',
    userDescription:
      'Generate validated PY, JS, TS, HTML, CSS, JAVA, KT, C, CPP, PHP, SQL, SH, CMD, BAT, JSON, XML, YAML, TXT, MD, PDF, DOCX, RTF, CSV, XLSX, and ZIP project bundles.',
    adminDescription: 'Local validated file generator & multi-file ZIP packager (pdfkit, docx, xlsx, jszip, py_compile).',
    capabilityId: 'file_generation',
    permission: 'user',
    timeoutMs: 45000,
    inputSchema: { format: 'string', fileName: 'string', content: 'string|object' },
    outputSchema: { assetId: 'string', downloadUrl: 'string', previewUrl: 'string' },
    installationSource: 'Built-in File Generators (pdfkit, docx, xlsx, jszip)',
    installMethod: 'builtin',
  },
  {
    id: 'date_calculator',
    name: 'date_calculator',
    displayName: 'Date & Time Calculator',
    userDescription: 'Compute date intervals, weekday lookups, and calendar arithmetic accurately.',
    adminDescription: 'Deterministic UTC calendar date arithmetic engine.',
    capabilityId: 'calculator',
    permission: 'user',
    timeoutMs: 3000,
    inputSchema: { expression: 'string' },
    outputSchema: { formattedResult: 'string', normalizedExpression: 'string' },
    installationSource: 'Built-in MoonPro Date Calculator',
    installMethod: 'builtin',
  },
  {
    id: 'code_assistant',
    name: 'code_assistant',
    displayName: 'Code Generator & Project Builder',
    userDescription: 'Generate multi-language source files, scripts, landing pages, explanations, reviews, and ZIP bundles.',
    adminDescription: 'Local LLM code synthesis with syntax verification and multi-file bundler.',
    capabilityId: 'file_generation',
    permission: 'user',
    timeoutMs: 60000,
    inputSchema: { prompt: 'string', format: 'string?' },
    outputSchema: { files: 'array' },
    installationSource: 'Built-in Local Code Synthesis Engine',
    installMethod: 'builtin',
  },
  {
    id: 'research_comparison',
    name: 'research_comparison',
    displayName: 'Multi-Source Research & Citations',
    userDescription: 'Search public websites, open top sources, compare findings, and attach verified URLs.',
    adminDescription: 'Multi-source SSRF-guarded web fetcher with paywall/CAPTCHA detection and citation builder.',
    capabilityId: 'web_research',
    permission: 'user',
    timeoutMs: 30000,
    inputSchema: { query: 'string' },
    outputSchema: { hits: 'array', sources: 'array' },
    installationSource: 'Built-in Multi-Source Research Engine',
    installMethod: 'builtin',
  },
  {
    id: 'document_comparison',
    name: 'document_comparison',
    displayName: 'Document & Dataset Comparison',
    userDescription: 'Compare uploaded documents, tables, and structured reports side-by-side.',
    adminDescription: 'Built-in document & structured file diff comparator.',
    capabilityId: 'file_upload',
    permission: 'user',
    timeoutMs: 20000,
    inputSchema: { fileAId: 'string', fileBId: 'string' },
    outputSchema: { comparison: 'object' },
    installationSource: 'Built-in Document Comparator',
    installMethod: 'builtin',
  },
  {
    id: 'conversation_search',
    name: 'conversation_search',
    displayName: 'Conversation & Memory Search',
    userDescription: 'Search past workspace conversations and saved personal memories for context.',
    adminDescription: 'SQLite user-scoped conversation and memory retrieval tool.',
    capabilityId: 'embeddings',
    permission: 'user',
    timeoutMs: 5000,
    inputSchema: { query: 'string' },
    outputSchema: { matches: 'array' },
    installationSource: 'Built-in Workspace Search',
    installMethod: 'builtin',
  },
  {
    id: 'speech_recognition',
    name: 'speech_recognition',
    displayName: 'Speech Recognition (Local Whisper)',
    userDescription: 'Transcribe voice recordings locally when speech recognition is installed.',
    adminDescription: 'Local Whisper CLI (`whisper-cli` / `whisper`) with GGML model in ai/models/.',
    capabilityId: 'speech_recognition',
    permission: 'user',
    timeoutMs: 60000,
    inputSchema: { fileId: 'string', language: 'string?' },
    outputSchema: { transcript: 'string' },
    installationSource: 'https://github.com/ggml-org/whisper.cpp | https://github.com/openai/whisper',
    installMethod: 'external_model',
  },
  {
    id: 'text_to_speech',
    name: 'text_to_speech',
    displayName: 'Voice Synthesis (Local Piper)',
    userDescription: 'Convert responses into spoken audio locally when voice synthesis is installed.',
    adminDescription: 'Local Piper CLI (`piper`) with ONNX voice model in ai/models/.',
    capabilityId: 'speech_synthesis',
    permission: 'user',
    timeoutMs: 45000,
    inputSchema: { text: 'string', voice: 'string?' },
    outputSchema: { assetId: 'string', downloadUrl: 'string' },
    installationSource: 'https://github.com/rhasspy/piper',
    installMethod: 'external_model',
    aliases: ['speech_synthesis'],
  },
  {
    id: 'image_understanding',
    name: 'image_understanding',
    displayName: 'Image Understanding',
    userDescription: 'Inspect images with local vision reasoning or OCR text extraction.',
    adminDescription: 'Local VLM (LLaVA/Qwen-VL via Ollama or llama.cpp) paired with Tesseract OCR.',
    capabilityId: 'vision_understanding',
    permission: 'user',
    timeoutMs: 90000,
    inputSchema: { fileId: 'string', question: 'string' },
    outputSchema: { analysis: 'string' },
    installationSource: 'https://ollama.com/library | https://github.com/ggml-org/llama.cpp',
    installMethod: 'external_model',
    aliases: ['vision_analysis'],
  },
  {
    id: 'image_generation',
    name: 'image_generation',
    displayName: 'Image Generation (MoonPro 1.0.1)',
    userDescription: 'Generate raster PNG images directly in MoonPro 1.0.1 with automatic lazy dependency setup.',
    adminDescription: 'Local CPU/GPU Stable Diffusion engine (`segmind/tiny-sd` or local SD WebUI / ComfyUI) with lazy venv/model auto-install.',
    capabilityId: 'image_generation',
    permission: 'user',
    timeoutMs: 300000,
    inputSchema: { prompt: 'string', width: 'number', height: 'number' },
    outputSchema: { jobId: 'string', assetId: 'string?' },
    installationSource: 'Lazy Python venv + diffusers + segmind/tiny-sd (or local SD WebUI / ComfyUI)',
    installMethod: 'external_model',
  },
  {
    id: 'video_understanding',
    name: 'video_understanding',
    displayName: 'Video Understanding',
    userDescription: 'Extract video metadata and key frames for inspection.',
    adminDescription: 'Local ffmpeg metadata & frame extractor paired with VLM when installed.',
    capabilityId: 'video_understanding',
    permission: 'user',
    timeoutMs: 120000,
    inputSchema: { fileId: 'string', maxFrames: 'number?' },
    outputSchema: { frames: 'array', metadata: 'object' },
    installationSource: 'Debian APT: ffmpeg',
    installMethod: 'apt',
    aptPackages: ['ffmpeg'],
  },
  {
    id: 'video_generation',
    name: 'video_generation',
    displayName: 'Video Generation (MoonPro 1.0.1)',
    userDescription: 'Generate MP4 videos (10s, 30s, 60s, or custom up to 3600s) in MoonPro 1.0.1 with live progress and cancellation.',
    adminDescription: 'Local GPU Wan worker or CPU diffusion keyframes + FFmpeg multi-segment stitching (1..3600s).',
    capabilityId: 'video_generation',
    permission: 'user',
    timeoutMs: 900000,
    inputSchema: { prompt: 'string', durationSeconds: 'number' },
    outputSchema: { jobId: 'string', assetId: 'string?' },
    installationSource: 'FFmpeg + Lazy Local Diffusion Keyframes (or GPU Wan Video Worker)',
    installMethod: 'external_model',
  },
  {
    id: 'local_embeddings',
    name: 'local_embeddings',
    displayName: 'Memory & Knowledge Retrieval',
    userDescription: 'Search relevant saved memories and uploaded project files automatically.',
    adminDescription: 'Local lexical/dense embedding similarity engine separated from text generation.',
    capabilityId: 'embeddings',
    permission: 'user',
    timeoutMs: 5000,
    inputSchema: { query: 'string', projectId: 'string?' },
    outputSchema: { memories: 'array', excerpts: 'array' },
    installationSource: 'Built-in Local Embedding Engine + Optional Ollama Embedding Model',
    installMethod: 'builtin',
    aliases: ['memory_retrieval', 'project_knowledge_retrieval'],
  },
];

const installProgressMap = new Map<
  string,
  { status: 'installing' | 'failed'; progressPercent: number; errorMessage: string | null }
>();

function findToolByIdOrAlias(toolNameOrId: string): ToolDefinition | undefined {
  return TOOL_REGISTRY.find(
    (t) => t.id === toolNameOrId || t.name === toolNameOrId || t.aliases?.includes(toolNameOrId)
  );
}

function mapCapabilityToRuntimeStatus(capStatus: string): ToolRuntimeStatus {
  switch (capStatus) {
    case 'available':
    case 'available_with_limitations':
      return 'available';
    case 'model_not_installed':
      return 'not_installed';
    case 'hardware_insufficient':
      return 'hardware_insufficient';
    case 'disabled_by_admin':
      return 'disabled';
    case 'service_offline':
    case 'locked':
    case 'coming_soon':
    default:
      return 'unavailable';
  }
}

export async function listToolsWithAvailability(): Promise<ToolStatusView[]> {
  const [snapshot, hw, ocrHealth] = await Promise.all([
    getCapabilitySnapshot(),
    detectHardware(),
    checkTesseractHealth(),
  ]);
  const capMap = new Map(snapshot.capabilities.map((c) => [c.id, c]));
  const nowIso = new Date().toISOString();

  return TOOL_REGISTRY.map((tool) => {
    const cap = capMap.get(tool.capabilityId);
    const activeInstall = installProgressMap.get(tool.id);

    let installStatus: ToolStatusView['installStatus'] = 'installed';
    let runtimeStatus: ToolRuntimeStatus = mapCapabilityToRuntimeStatus(cap?.status || 'service_offline');
    let reason = cap?.reason || 'Tool status unavailable.';
    let errorMessage: string | null = null;

    if (tool.id === 'ocr') {
      if (!ocrHealth.available) {
        installStatus = 'not_installed';
        runtimeStatus = 'not_installed';
        reason = ocrHealth.error || 'Tesseract OCR is not installed.';
      } else {
        installStatus = 'installed';
        if (runtimeStatus !== 'disabled') runtimeStatus = 'available';
        reason = `${ocrHealth.version} ready (${ocrHealth.languages.join(', ')}).`;
      }
    } else if (tool.id === 'python_data_analysis') {
      if (!hw.binaries.python3) {
        installStatus = 'not_installed';
        runtimeStatus = 'not_installed';
      } else if (!hw.pythonPackages.pandas || !hw.pythonPackages.numpy) {
        installStatus = 'not_installed';
        runtimeStatus = runtimeStatus === 'disabled' ? 'disabled' : 'available';
        reason = 'Python 3 sandbox active; optional pandas/numpy packages not yet installed.';
      }
    } else if (tool.id === 'speech_recognition') {
      installStatus = hw.binaries.whisper ? 'installed' : 'not_installed';
    } else if (tool.id === 'text_to_speech') {
      installStatus = hw.binaries.piper ? 'installed' : 'not_installed';
    } else if (tool.id === 'video_understanding') {
      installStatus = hw.binaries.ffmpeg ? 'installed' : 'not_installed';
    } else if (tool.id === 'image_generation' || tool.id === 'video_generation') {
      installStatus = runtimeStatus === 'available' ? 'installed' : 'not_installed';
    }

    const pkgState = getDependencyState(tool.id);
    if (activeInstall?.status === 'installing') {
      installStatus = 'installing';
      runtimeStatus = 'installing';
      reason = pkgState?.message || `Installing verified dependencies (${activeInstall.progressPercent}%)...`;
    } else if (activeInstall?.status === 'failed') {
      installStatus = 'failed';
      runtimeStatus = 'failed';
      errorMessage = activeInstall.errorMessage;
      reason = activeInstall.errorMessage || reason;
    }

    const dependencyState: DependencyLifecycleState = pkgState
      ? pkgState.state
      : installStatus === 'installed' && runtimeStatus === 'available'
        ? 'ready'
        : runtimeStatus === 'hardware_insufficient'
          ? 'unsupported'
          : installStatus === 'not_installed'
            ? 'not_installed'
            : runtimeStatus === 'initializing'
              ? 'initializing'
              : runtimeStatus === 'installing'
                ? 'installing'
                : 'not_installed';

    return {
      ...tool,
      installStatus,
      runtimeStatus,
      dependencyState,
      status: runtimeStatus,
      reason,
      canAdminInstall: tool.installMethod === 'apt',
      lastHealthCheck: nowIso,
      errorMessage,
      progressPercent: pkgState?.progressPercent ?? activeInstall?.progressPercent,
    };
  });
}

export async function runToolHealthCheck(toolId: string): Promise<ToolStatusView> {
  await detectHardware(true);
  const tools = await listToolsWithAvailability();
  const found = tools.find((t) => t.id === toolId || t.name === toolId);
  if (!found) {
    throw new Error(`Tool "${toolId}" not found.`);
  }
  if (found.installStatus === 'failed') {
    installProgressMap.delete(found.id);
    const refreshed = await listToolsWithAvailability();
    return refreshed.find((t) => t.id === found.id) || found;
  }
  return found;
}

export async function setToolEnabledByAdmin(
  toolId: string,
  enabled: boolean,
  adminUserId: string
): Promise<ToolStatusView> {
  const tool = findToolByIdOrAlias(toolId);
  if (!tool) throw new Error(`Unknown tool "${toolId}".`);

  const db = getDb();
  db.prepare(`
    INSERT INTO capability_overrides (capability_id, admin_disabled, reason, updated_at)
    VALUES (?, ?, ?, datetime('now'))
    ON CONFLICT(capability_id) DO UPDATE SET
      admin_disabled = excluded.admin_disabled,
      reason = excluded.reason,
      updated_at = datetime('now')
  `).run(tool.capabilityId, enabled ? 0 : 1, enabled ? null : 'Disabled by administrator.');

  db.prepare(`
    INSERT INTO admin_logs (id, admin_user_id, action, target_type, target_id, details_json)
    VALUES (?, ?, ?, 'tool', ?, ?)
  `).run(crypto.randomUUID(), adminUserId, enabled ? 'enable_tool' : 'disable_tool', tool.id, JSON.stringify({ capabilityId: tool.capabilityId }));

  return runToolHealthCheck(tool.id);
}

export async function installToolDependenciesByAdmin(
  toolId: string,
  adminUserId: string
): Promise<ToolStatusView> {
  const tool = findToolByIdOrAlias(toolId);
  if (!tool) throw new Error(`Unknown tool "${toolId}".`);

  if (tool.installMethod === 'builtin') {
    return runToolHealthCheck(tool.id);
  }
  if (tool.installMethod !== 'apt' || !tool.aptPackages?.length) {
    throw new Error(
      `Tool "${tool.displayName}" requires a local model/service binary from ${tool.installationSource}. Automatic OS package installation is not applicable.`
    );
  }

  installProgressMap.set(tool.id, { status: 'installing', progressPercent: 5, errorMessage: null });
  writeLog('AUDIT', 'Admin requested serialized tool installation', {
    toolId: tool.id,
    packages: tool.aptPackages,
    adminUserId,
  });

  try {
    await installAptPackagesSerialized({
      dependencyId: tool.id,
      packages: tool.aptPackages,
      minDiskMb: 256,
      minFreeRamMb: 256,
      onStateChange: (rec) => {
        if (rec.state === 'failed') {
          installProgressMap.set(tool.id, {
            status: 'failed',
            progressPercent: 0,
            errorMessage: rec.errorMessage || 'Verified package installation failed.',
          });
        } else if (rec.state !== 'ready') {
          installProgressMap.set(tool.id, {
            status: 'installing',
            progressPercent: rec.progressPercent,
            errorMessage: null,
          });
        }
      },
      verifyInstalledFn: async () => {
        await detectHardware(true);
        if (tool.id === 'ocr') {
          const health = await checkTesseractHealth();
          return {
            ok: health.available,
            detail: health.available
              ? `${health.version} verified`
              : health.error || 'Tesseract binary not detected after install',
          };
        }
        const hw = await detectHardware(true);
        if (tool.id === 'python_data_analysis') {
          const ok = hw.binaries.python3 && hw.pythonPackages.pandas && hw.pythonPackages.numpy;
          return { ok, detail: ok ? 'Python data packages verified' : 'Python data packages missing after install' };
        }
        if (tool.id === 'video_understanding') {
          return { ok: hw.binaries.ffmpeg, detail: hw.binaries.ffmpeg ? 'ffmpeg verified' : 'ffmpeg missing' };
        }
        return { ok: true };
      },
    });

    installProgressMap.delete(tool.id);
    const verified = await runToolHealthCheck(tool.id);

    const db = getDb();
    db.prepare(`
      INSERT INTO admin_logs (id, admin_user_id, action, target_type, target_id, details_json)
      VALUES (?, ?, 'install_tool_dependencies', 'tool', ?, ?)
    `).run(crypto.randomUUID(), adminUserId, tool.id, JSON.stringify({ packages: tool.aptPackages, runtimeStatus: verified.runtimeStatus }));

    return verified;
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Verified package installation failed.';
    installProgressMap.set(tool.id, { status: 'failed', progressPercent: 0, errorMessage: msg });
    writeLog('ERROR', 'Tool dependency installation failed', { toolId: tool.id, error: msg });
    throw err;
  }
}

export async function validateToolInvocation(options: {
  toolName: string;
  userRole: 'user' | 'admin';
  allowedAssistantTools?: string[] | null;
}): Promise<{ allowed: boolean; reason?: string; tool?: ToolDefinition }> {
  if (options.toolName === 'chat_inference') {
    const snapshot = await getCapabilitySnapshot();
    const cap = snapshot.capabilities.find((c) => c.id === 'chat_inference');
    if (!cap || (cap.status !== 'available' && cap.status !== 'available_with_limitations')) {
      return { allowed: false, reason: cap?.reason || 'Chat model unavailable.' };
    }
    return { allowed: true };
  }

  const tool = findToolByIdOrAlias(options.toolName);
  if (!tool) {
    return { allowed: false, reason: `Unknown tool: ${options.toolName}` };
  }
  if (tool.permission === 'admin' && options.userRole !== 'admin') {
    return { allowed: false, reason: 'Administrator permission required for this tool.' };
  }
  if (options.allowedAssistantTools && options.allowedAssistantTools.length > 0) {
    const matchesAllowed =
      options.allowedAssistantTools.includes(tool.id) ||
      options.allowedAssistantTools.includes(tool.name) ||
      Boolean(tool.aliases?.some((a) => options.allowedAssistantTools!.includes(a)));
    if (!matchesAllowed) {
      return { allowed: false, reason: `Custom assistant is not authorized to use tool "${tool.displayName}".` };
    }
  }

  const allTools = await listToolsWithAvailability();
  const status = allTools.find((t) => t.id === tool.id);
  if (!status || status.runtimeStatus !== 'available') {
    return {
      allowed: false,
      reason: status?.reason || `Tool "${tool.displayName}" is ${status?.runtimeStatus || 'unavailable'}.`,
    };
  }

  return { allowed: true, tool };
}
