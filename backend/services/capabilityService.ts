import { getDb } from '../database/db.ts';
import { getPublicAiVersionCatalog, type PublicAiVersionEntry } from './aiVersionRegistry.ts';
import { detectHardware, type HardwareProfile } from './hardwareService.ts';
import { getBootstrapStatus, type BootstrapStatusSnapshot } from './modelBootstrapService.ts';
import { listModels, type LocalModelRecord } from './modelManager.ts';

export type CapabilityStatus =
  | 'available'
  | 'available_with_limitations'
  | 'model_not_installed'
  | 'hardware_insufficient'
  | 'service_offline'
  | 'locked'
  | 'coming_soon'
  | 'disabled_by_admin';

export interface CapabilityEntry {
  id: string;
  name: string;
  category: string;
  requiredVersion: 'moonpro' | 'moonpro_plus' | 'moonpro_plusplus';
  status: CapabilityStatus;
  reason: string;
  remediation?: string;
}

export interface VersionEntitlement {
  versionId: 'moonpro' | 'moonpro_plus' | 'moonpro_plusplus';
  displayName: string;
  badgeLabel: string;
  status: 'available' | 'locked' | 'coming_soon' | 'disabled_by_admin';
  description: string;
  capabilities: string[];
}

export interface CapabilitySnapshot {
  versions: VersionEntitlement[];
  aiVersions: PublicAiVersionEntry[];
  capabilities: CapabilityEntry[];
  hardware: HardwareProfile;
  models: LocalModelRecord[];
  modelBootstrap: BootstrapStatusSnapshot;
  activeTextModelCount: number;
  activeVisionModelCount: number;
}

export function getVersionEntitlements(): VersionEntitlement[] {
  const db = getDb();
  const rows = db
    .prepare("SELECT * FROM version_entitlements ORDER BY CASE version_id WHEN 'moonpro' THEN 1 WHEN 'moonpro_plus' THEN 2 ELSE 3 END")
    .all() as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    versionId: r.version_id as VersionEntitlement['versionId'],
    displayName: String(r.display_name),
    badgeLabel: String(r.badge_label),
    status: r.status as VersionEntitlement['status'],
    description: String(r.description),
    capabilities: JSON.parse(String(r.capabilities_json || '[]')) as string[],
  }));
}

export function isVersionUnlocked(versionId: string): boolean {
  const db = getDb();
  const row = db.prepare('SELECT status FROM version_entitlements WHERE version_id = ?').get(versionId) as
    | { status: string }
    | undefined;
  return Boolean(row && row.status === 'available');
}

export async function getCapabilitySnapshot(): Promise<CapabilitySnapshot> {
  const db = getDb();
  const [hardware, models] = await Promise.all([detectHardware(), listModels()]);
  const versions = getVersionEntitlements();
  const versionMap = new Map(versions.map((v) => [v.versionId, v]));

  const overridesRows = db.prepare('SELECT * FROM capability_overrides').all() as Array<{
    capability_id: string;
    admin_disabled: number;
    reason: string | null;
  }>;
  const overrides = new Map(overridesRows.map((o) => [o.capability_id, o]));

  const loadedTextModels = models.filter((m) => m.modality === 'text' && m.health === 'healthy');
  const installedTextModels = models.filter((m) => m.modality === 'text' && m.isInstalled);
  const loadedVisionModels = models.filter((m) => m.modality === 'vision' && m.health === 'healthy');
  const loadedImageGenModels = models.filter((m) => m.modality === 'image' && m.health === 'healthy');
  const loadedVideoGenModels = models.filter((m) => m.modality === 'video' && m.health === 'healthy');

  const resolve = (
    id: string,
    name: string,
    category: string,
    requiredVersion: CapabilityEntry['requiredVersion'],
    probeFn: () => { status: CapabilityStatus; reason: string; remediation?: string }
  ): CapabilityEntry => {
    const adminOverride = overrides.get(id);
    if (adminOverride?.admin_disabled) {
      return {
        id,
        name,
        category,
        requiredVersion,
        status: 'disabled_by_admin',
        reason: adminOverride.reason || 'Disabled by administrator.',
      };
    }

    const ver = versionMap.get(requiredVersion);
    if (!ver || ver.status !== 'available') {
      return {
        id,
        name,
        category,
        requiredVersion,
        status: ver?.status === 'coming_soon' ? 'coming_soon' : 'locked',
        reason: `${ver?.displayName || requiredVersion} is currently locked by Moon Studio.`,
      };
    }

    const probed = probeFn();
    return {
      id,
      name,
      category,
      requiredVersion,
      ...probed,
    };
  };

  const modelBootstrap = getBootstrapStatus();

  const capabilities: CapabilityEntry[] = [
    resolve('chat_inference', 'Local AI Chat & Reasoning', 'Core AI', 'moonpro', () => {
      if (loadedTextModels.length > 0) {
        return {
          status: 'available',
          reason: `${loadedTextModels.length} local text model(s) online and verified.`,
        };
      }
      if (
        modelBootstrap.stage === 'checking_local_models' ||
        modelBootstrap.stage === 'preparing_installation' ||
        modelBootstrap.stage === 'downloading_model' ||
        modelBootstrap.stage === 'verifying_model' ||
        modelBootstrap.stage === 'initializing_engine' ||
        modelBootstrap.stage === 'testing_model'
      ) {
        const pct = modelBootstrap.stage === 'downloading_model' ? ` (${modelBootstrap.progressPercent}%)` : '';
        return {
          status: 'service_offline',
          reason: `${modelBootstrap.stageLabel}${pct} — local model bootstrap in progress.`,
          remediation: 'Wait for automatic default model initialization to finish or inspect status in Admin Console.',
        };
      }
      if (modelBootstrap.stage === 'hardware_insufficient') {
        return {
          status: 'hardware_insufficient',
          reason: modelBootstrap.errorMessage || 'Host RAM or disk space is insufficient for local inference.',
          remediation: modelBootstrap.remediation || undefined,
        };
      }
      if (modelBootstrap.stage === 'download_failed' || modelBootstrap.stage === 'inference_test_failed') {
        return {
          status: 'service_offline',
          reason: modelBootstrap.errorMessage || 'Automatic model installation failed.',
          remediation: modelBootstrap.remediation || 'Retry installation from Moon Studio Administration.',
        };
      }
      if (installedTextModels.length > 0) {
        return {
          status: 'service_offline',
          reason: 'Local GGUF model files exist, but llama-server or Ollama is offline.',
          remediation: 'Start or retry the local inference engine in Admin Console or run scripts/start.sh.',
        };
      }
      return {
        status: 'model_not_installed',
        reason: 'No local GGUF model or Ollama model detected yet.',
        remediation: 'Use Admin Console -> Retry Automatic Installation to fetch default Qwen3-0.6B-Q8_0.gguf.',
      };
    }),
    resolve('calculator', 'Calculator & Unit Converter', 'Productivity', 'moonpro', () => ({
      status: 'available',
      reason: 'Deterministic mathematical parser, percentages, scientific functions, and unit conversions ready.',
    })),
    resolve('ocr', 'OCR Text Extraction (Tesseract)', 'Knowledge', 'moonpro', () => {
      if (hardware.binaries.tesseract) {
        return {
          status: 'available',
          reason: 'Tesseract OCR engine ready to extract printed or screenshot text from uploaded images.',
        };
      }
      return {
        status: 'model_not_installed',
        reason: 'Tesseract OCR engine is not installed on this host.',
        remediation: 'Administrator can install verified official tesseract-ocr from Admin Console.',
      };
    }),
    resolve('file_upload', 'File Upload & Document Processing', 'Knowledge', 'moonpro', () => ({
      status: 'available',
      reason: 'Local parsers active for PDF, DOCX, XLSX, CSV, JSON, Markdown, and source code.',
    })),
    resolve('data_analysis', 'Data Analysis & Charting', 'Knowledge', 'moonpro', () => {
      const hasPy = hardware.binaries.python3;
      const pkgs = hardware.pythonPackages;
      const fullDataStack = Boolean(hasPy && pkgs?.pandas && pkgs?.numpy);
      return {
        status: hasPy ? 'available' : 'available_with_limitations',
        reason: fullDataStack
          ? 'Statistical analyzer and isolated Python 3 data science sandbox (pandas, numpy, matplotlib, openpyxl) ready.'
          : hasPy
            ? 'Statistical dataset analyzer and isolated Python 3 sandbox active.'
            : 'Built-in dataset analyzer active; Python sandbox unavailable.',
      };
    }),
    resolve('embeddings', 'Knowledge Embeddings & Search', 'Knowledge', 'moonpro', () => ({
      status: 'available',
      reason: 'Local memory and project document retrieval engine active.',
    })),
    resolve('file_generation', 'Downloadable File Generation', 'Productivity', 'moonpro', () => ({
      status: 'available',
      reason: 'Generates TXT, MD, PDF, DOCX, XLSX, CSV, JSON, HTML, CSS, JS, and ZIP files locally.',
    })),
    resolve('projects', 'Projects & Isolated Context', 'Productivity', 'moonpro', () => ({
      status: 'available',
      reason: 'Project workspaces, instructions, and isolated file knowledge active.',
    })),
    resolve('memory', 'Persistent Memory', 'Productivity', 'moonpro', () => ({
      status: 'available',
      reason: 'SQLite-backed user memory with local TF-IDF/embedding retrieval active.',
    })),
    resolve('workspace', 'Code & Document Workspace', 'Productivity', 'moonpro', () => ({
      status: 'available',
      reason: 'Multi-file code & Markdown workspace active.',
    })),
    resolve('custom_assistants', 'Custom AI Assistants', 'Ecosystem', 'moonpro', () => ({
      status: 'available',
      reason: 'Custom assistant configuration and tool permission enforcement active.',
    })),
    resolve('web_research', 'Web Research & Citation Extractor', 'Knowledge', 'moonpro', () => ({
      status: 'available_with_limitations',
      reason:
        loadedTextModels.length > 0
          ? 'Public web search and webpage citation extraction ready.'
          : 'Public web search and citation extraction ready; summarization awaits active AI model.',
    })),
    resolve('developer_api', 'MoonPro Developer API (/api/v1)', 'Ecosystem', 'moonpro', () => ({
      status: 'available',
      reason: 'Authenticated REST & SSE endpoints with API key management active.',
    })),
    resolve('vision_understanding', 'Image Understanding (VLM)', 'Multimodal', 'moonpro', () => {
      if (loadedVisionModels.length > 0) {
        return {
          status: 'available',
          reason: `${loadedVisionModels.length} local vision-language model(s) online.`,
        };
      }
      if (hardware.binaries.tesseract) {
        return {
          status: 'available_with_limitations',
          reason: 'OCR text extraction active for images; full visual scene understanding requires an installed vision model.',
          remediation: 'Install a vision model in Ollama or run a multimodal llama-server instance.',
        };
      }
      return {
        status: 'model_not_installed',
        reason: 'No local vision-language model (e.g., LLaVA/Qwen-VL GGUF) is loaded.',
        remediation: 'Install a vision model in Ollama or run a multimodal llama-server instance.',
      };
    }),
    resolve('video_understanding', 'Video Understanding & Frame Extraction', 'Multimodal', 'moonpro', () => {
      if (!hardware.binaries.ffmpeg) {
        return {
          status: 'service_offline',
          reason: 'ffmpeg binary not installed on host.',
        };
      }
      if (loadedVisionModels.length === 0) {
        return {
          status: 'available_with_limitations',
          reason: 'Local ffmpeg metadata & frame extraction active; visual frame analysis requires a local vision model.',
        };
      }
      return { status: 'available', reason: 'ffmpeg + local vision model active.' };
    }),
    resolve('speech_recognition', 'Speech-to-Text (Whisper)', 'Voice', 'moonpro', () => {
      if (hardware.binaries.whisper) {
        return { status: 'available', reason: 'Local Whisper CLI detected.' };
      }
      return {
        status: 'model_not_installed',
        reason: 'Local Whisper speech recognition engine is not installed.',
        remediation: 'Install whisper.cpp locally and place a Whisper model in ai/models/.',
      };
    }),
    resolve('speech_synthesis', 'Text-to-Speech (Piper)', 'Voice', 'moonpro', () => {
      if (hardware.binaries.piper) {
        return { status: 'available', reason: 'Local Piper TTS engine detected.' };
      }
      return {
        status: 'model_not_installed',
        reason: 'Local Piper TTS binary/voice model is not installed.',
        remediation: 'Install Piper TTS and configure a local ONNX voice model.',
      };
    }),
    resolve('image_generation', 'Local Image Generation (MoonPro 1.0.1)', 'Multimodal', 'moonpro', () => {
      if (hardware.totalRamMb < 2048 || (hardware.diskAvailableMb !== null && hardware.diskAvailableMb < 2500)) {
        return {
          status: 'hardware_insufficient',
          reason: 'Insufficient RAM or disk space for local diffusion image generation.',
        };
      }
      if (loadedImageGenModels.length > 0) {
        return { status: 'available', reason: 'Local diffusion image service online (MoonPro 1.0.1).' };
      }
      return {
        status: 'available',
        reason: 'Available in MoonPro 1.0.1 (dependencies auto-install lazily on first use).',
      };
    }),
    resolve('video_generation', 'Local Video Generation (MoonPro 1.0.1)', 'Multimodal', 'moonpro', () => {
      if (!hardware.binaries.ffmpeg) {
        return {
          status: 'service_offline',
          reason: 'FFmpeg binary not detected on this host.',
        };
      }
      if (hardware.totalRamMb < 2048 || (hardware.diskAvailableMb !== null && hardware.diskAvailableMb < 2500)) {
        return {
          status: 'hardware_insufficient',
          reason: 'Insufficient RAM or disk space for local video synthesis.',
        };
      }
      if (loadedVideoGenModels.length > 0) {
        return { status: 'available', reason: 'Local video generation worker online (MoonPro 1.0.1).' };
      }
      return {
        status: 'available',
        reason: 'Available in MoonPro 1.0.1 (10s/30s/60s presets & custom up to 3600s via local diffusion + FFmpeg).',
      };
    }),
    resolve('realtime_voice', 'Real-Time Voice Mode', 'Voice', 'moonpro_plusplus', () => ({
      status: hardware.binaries.whisper && hardware.binaries.piper ? 'available' : 'model_not_installed',
      reason: 'Requires both local Whisper STT and Piper TTS streaming engines.',
    })),
  ];

  return {
    versions,
    aiVersions: getPublicAiVersionCatalog(),
    capabilities,
    hardware,
    models,
    modelBootstrap,
    activeTextModelCount: loadedTextModels.length,
    activeVisionModelCount: loadedVisionModels.length,
  };
}
