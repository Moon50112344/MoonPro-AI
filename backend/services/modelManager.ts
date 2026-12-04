import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getConfig, isPrivateOrLocalInferenceUrl, PATHS } from '../config/env.ts';
import { getDb } from '../database/db.ts';
import { writeLog } from './logger.ts';
import { getManagedLlamacppUrl } from './modelBootstrapService.ts';

import { getBootstrapStatus } from './modelBootstrapService.ts';

export function loadModelConfigFile(): Record<string, unknown> {
  try {
    if (fs.existsSync(PATHS.modelConfigFile)) {
      return JSON.parse(fs.readFileSync(PATHS.modelConfigFile, 'utf8')) as Record<string, unknown>;
    }
  } catch {
    // ignore invalid config JSON
  }
  return {};
}

export interface LocalModelRecord {
  id: string;
  name: string;
  publicName: string;
  publicSubtitle: string;
  publicStatus: 'available' | 'initializing' | 'unavailable';
  provider: 'llamacpp' | 'ollama' | 'local-http' | 'vision' | 'image-gen' | 'video-gen' | 'whisper' | 'piper';
  modality: 'text' | 'vision' | 'image' | 'video' | 'audio' | 'embedding';
  filePath: string | null;
  endpointUrl: string | null;
  contextLength: number;
  ramRequiredMb: number;
  isInstalled: boolean;
  isLoaded: boolean;
  capabilities: string[];
  config: {
    temperature: number;
    top_p: number;
    max_tokens: number;
    context_length: number;
  };
  health: 'healthy' | 'offline' | 'not_installed';
}

function toPublicModelPresentation(
  rawName: string,
  modality: LocalModelRecord['modality'],
  health: LocalModelRecord['health'],
  indexInList: number
): { publicName: string; publicSubtitle: string; publicStatus: 'available' | 'initializing' | 'unavailable' } {
  const lower = rawName.toLowerCase();
  const bootstrap = getBootstrapStatus();
  const bootstrapping = [
    'idle',
    'checking_local_models',
    'preparing_installation',
    'downloading_model',
    'verifying_model',
    'initializing_engine',
    'testing_model',
  ].includes(bootstrap.stage);

  const publicStatus: 'available' | 'initializing' | 'unavailable' =
    health === 'healthy' ? 'available' : bootstrapping ? 'initializing' : 'unavailable';

  if (lower.includes('qwen3-0.6b') || (modality === 'text' && indexInList === 0)) {
    return {
      publicName: 'MoonPro 1.0.0',
      publicSubtitle:
        publicStatus === 'available'
          ? 'Default assistant model'
          : publicStatus === 'initializing'
            ? 'Initializing...'
            : 'Temporarily unavailable',
      publicStatus,
    };
  }

  // Strip raw quantization/GGUF tags cleanly if additional real models exist
  const cleaned = rawName
    .replace(/\.gguf$/i, '')
    .replace(/[-_](q\d+(_k(_[ms])?|_\d+)?|fp16|bf16|f16|int\d+)/gi, '')
    .replace(/[-_:]+/g, ' ')
    .trim();

  const friendlyName = cleaned ? `MoonPro ${cleaned}` : 'MoonPro Assistant';
  return {
    publicName: friendlyName,
    publicSubtitle:
      modality === 'vision'
        ? 'Visual reasoning model'
        : publicStatus === 'available'
          ? 'Available assistant model'
          : publicStatus === 'initializing'
            ? 'Initializing...'
            : 'Temporarily unavailable',
    publicStatus,
  };
}

async function probeJson(url: string, timeoutMs = 1200): Promise<{ ok: boolean; data?: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return { ok: false };
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('application/json')) return { ok: false };
    const data = await res.json();
    return { ok: true, data };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

export async function probeInferenceServices(): Promise<{
  llamacppOnline: boolean;
  activeLlamaUrl: string | null;
  ollamaOnline: boolean;
  ollamaModels: Array<{ name: string; sizeBytes: number }>;
  ggufFiles: Array<{ name: string; filePath: string; sizeMb: number }>;
}> {
  const cfg = getConfig();

  // Scan ai/models for actual .gguf files
  const ggufFiles: Array<{ name: string; filePath: string; sizeMb: number }> = [];
  try {
    if (fs.existsSync(PATHS.modelsDir)) {
      const entries = fs.readdirSync(PATHS.modelsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isFile() && entry.name.toLowerCase().endsWith('.gguf')) {
          const full = path.join(PATHS.modelsDir, entry.name);
          const stats = fs.statSync(full);
          if (stats.size > 1024 * 1024) {
            ggufFiles.push({
              name: entry.name,
              filePath: full,
              sizeMb: Math.round(stats.size / (1024 * 1024)),
            });
          }
        }
      }
    }
  } catch {
    // ignore scan errors
  }

  const managedUrl = getManagedLlamacppUrl();
  const [llamaProbe, managedLlamaProbe, ollamaProbe] = await Promise.all([
    probeJson(`${cfg.llamacppUrl}/health`, 800),
    managedUrl && managedUrl !== cfg.llamacppUrl ? probeJson(`${managedUrl}/health`, 800) : Promise.resolve({ ok: false }),
    probeJson(`${cfg.ollamaUrl}/api/tags`, 800),
  ]);

  const isValidLlamaResponse = (probe: { ok: boolean; data?: unknown }) =>
    Boolean(
      probe.ok &&
        probe.data &&
        typeof probe.data === 'object' &&
        ('status' in probe.data || 'slots_idle' in probe.data)
    );

  const extLlamaOnline = isValidLlamaResponse(llamaProbe);
  const managedLlamaOnline = isValidLlamaResponse(managedLlamaProbe);
  const llamacppOnline = extLlamaOnline || managedLlamaOnline;
  const activeLlamaUrl = managedLlamaOnline ? managedUrl : extLlamaOnline ? cfg.llamacppUrl : null;

  const ollamaModels: Array<{ name: string; sizeBytes: number }> = [];
  const ollamaOnline = Boolean(
    ollamaProbe.ok &&
      ollamaProbe.data &&
      typeof ollamaProbe.data === 'object' &&
      Array.isArray((ollamaProbe.data as { models?: unknown }).models)
  );
  if (ollamaOnline) {
    const modelsArr = (ollamaProbe.data as { models: Array<{ name?: string; size?: number }> }).models;
    for (const m of modelsArr) {
      if (m.name) {
        ollamaModels.push({ name: m.name, sizeBytes: Number(m.size || 0) });
      }
    }
  }

  return {
    llamacppOnline,
    activeLlamaUrl,
    ollamaOnline,
    ollamaModels,
    ggufFiles,
  };
}

export async function listModels(): Promise<LocalModelRecord[]> {
  const db = getDb();
  const cfg = getConfig();
  const probe = await probeInferenceServices();
  const effectiveLlamaUrl = probe.activeLlamaUrl || cfg.llamacppUrl;

  // Sync discovered GGUF files and Ollama models honestly into DB
  const upsert = db.prepare(`
    INSERT INTO models (id, name, provider, modality, file_path, endpoint_url, context_length, ram_required_mb, is_installed, is_loaded, capabilities_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
      is_installed = excluded.is_installed,
      is_loaded = excluded.is_loaded,
      endpoint_url = excluded.endpoint_url,
      updated_at = datetime('now')
  `);

  for (const gguf of probe.ggufFiles) {
    const id = `gguf:${gguf.name}`;
    const estRam = Math.max(1024, Math.round(gguf.sizeMb * 1.25));
    upsert.run(
      id,
      gguf.name.replace(/\.gguf$/i, ''),
      'llamacpp',
      'text',
      gguf.filePath,
      effectiveLlamaUrl,
      4096,
      estRam,
      1,
      probe.llamacppOnline ? 1 : 0,
      JSON.stringify(['chat', 'reasoning', 'code'])
    );
  }

  for (const om of probe.ollamaModels) {
    const id = `ollama:${om.name}`;
    const lower = om.name.toLowerCase();
    const isVision = lower.includes('llava') || lower.includes('vision') || lower.includes('vl') || lower.includes('moondream');
    const isEmbed = lower.includes('embed') || lower.includes('bge') || lower.includes('nomic');
    const modality = isEmbed ? 'embedding' : isVision ? 'vision' : 'text';
    const caps = isEmbed ? ['embeddings'] : isVision ? ['chat', 'vision'] : ['chat', 'reasoning', 'code'];
    const estRam = Math.max(1024, Math.round((om.sizeBytes / (1024 * 1024)) * 1.25));
    upsert.run(
      id,
      om.name,
      'ollama',
      modality,
      null,
      cfg.ollamaUrl,
      8192,
      estRam,
      1,
      1,
      JSON.stringify(caps)
    );
  }

  // If llama.cpp server is online externally even without GGUF in ai/models, register active endpoint
  if (probe.llamacppOnline && probe.ggufFiles.length === 0) {
    upsert.run(
      'llamacpp:active-server',
      'Local llama.cpp Server',
      'llamacpp',
      'text',
      null,
      effectiveLlamaUrl,
      4096,
      4096,
      1,
      1,
      JSON.stringify(['chat', 'reasoning', 'code'])
    );
  }

  const rows = db
    .prepare(
      `SELECT m.*, mc.temperature, mc.top_p, mc.max_tokens, mc.context_length as cfg_ctx
       FROM models m
       LEFT JOIN model_configs mc ON mc.model_id = m.id
       ORDER BY m.is_installed DESC, m.name ASC`
    )
    .all() as Array<Record<string, unknown>>;

  return rows.map((row, idx) => {
    const provider = row.provider as LocalModelRecord['provider'];
    const isInstalled = Boolean(row.is_installed);
    let isLoaded = Boolean(row.is_loaded);

    // Re-verify real file existence for GGUF models
    if (row.file_path && typeof row.file_path === 'string' && !fs.existsSync(row.file_path)) {
      isLoaded = false;
    }
    if (provider === 'llamacpp' && !probe.llamacppOnline) {
      isLoaded = false;
    }
    if (provider === 'ollama' && !probe.ollamaOnline) {
      isLoaded = false;
    }

    const health: LocalModelRecord['health'] = !isInstalled
      ? 'not_installed'
      : isLoaded
        ? 'healthy'
        : 'offline';

    const rawName = String(row.name);
    const modality = row.modality as LocalModelRecord['modality'];
    const publicInfo = toPublicModelPresentation(rawName, modality, health, idx);

    return {
      id: String(row.id),
      name: rawName,
      publicName: publicInfo.publicName,
      publicSubtitle: publicInfo.publicSubtitle,
      publicStatus: publicInfo.publicStatus,
      provider,
      modality,
      filePath: row.file_path ? String(row.file_path) : null,
      endpointUrl: row.endpoint_url ? String(row.endpoint_url) : null,
      contextLength: Number(row.cfg_ctx || row.context_length || 8192),
      ramRequiredMb: Number(row.ram_required_mb || 4096),
      isInstalled,
      isLoaded,
      capabilities: JSON.parse(String(row.capabilities_json || '[]')) as string[],
      config: {
        temperature: Number(row.temperature ?? 0.7),
        top_p: Number(row.top_p ?? 0.9),
        max_tokens: Number(row.max_tokens ?? 2048),
        context_length: Number(row.cfg_ctx || row.context_length || 8192),
      },
      health,
    };
  });
}

export function registerModel(input: {
  name: string;
  provider: LocalModelRecord['provider'];
  modality: LocalModelRecord['modality'];
  filePath?: string;
  endpointUrl?: string;
  contextLength?: number;
  ramRequiredMb?: number;
  capabilities?: string[];
}): { id: string; isInstalled: boolean } {
  if (input.endpointUrl && !isPrivateOrLocalInferenceUrl(input.endpointUrl)) {
    throw new Error('Model endpoint URL must be localhost or a private internal network address. External AI APIs are forbidden.');
  }
  if (input.filePath && !fs.existsSync(input.filePath)) {
    throw new Error('Specified model file path does not exist on disk.');
  }

  const db = getDb();
  const id = `${input.provider}:${crypto.randomUUID().slice(0, 8)}`;
  const isInstalled = Boolean(input.filePath && fs.existsSync(input.filePath));

  db.prepare(`
    INSERT INTO models (id, name, provider, modality, file_path, endpoint_url, context_length, ram_required_mb, is_installed, is_loaded, capabilities_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `).run(
    id,
    input.name.trim(),
    input.provider,
    input.modality,
    input.filePath || null,
    input.endpointUrl || null,
    input.contextLength || 8192,
    input.ramRequiredMb || 4096,
    isInstalled ? 1 : 0,
    JSON.stringify(input.capabilities || ['chat'])
  );

  db.prepare(`
    INSERT INTO model_configs (id, model_id, temperature, top_p, max_tokens, context_length)
    VALUES (?, ?, 0.7, 0.9, 2048, ?)
  `).run(crypto.randomUUID(), id, input.contextLength || 8192);

  writeLog('AUDIT', 'Registered local model', { modelId: id, provider: input.provider });
  return { id, isInstalled };
}

export function updateModelConfig(
  modelId: string,
  cfg: { temperature?: number; top_p?: number; max_tokens?: number; context_length?: number }
): void {
  const db = getDb();
  const existing = db.prepare('SELECT id FROM model_configs WHERE model_id = ?').get(modelId) as { id: string } | undefined;
  const temp = Math.min(2, Math.max(0, Number(cfg.temperature ?? 0.7)));
  const topP = Math.min(1, Math.max(0.05, Number(cfg.top_p ?? 0.9)));
  const maxTokens = Math.min(32768, Math.max(64, Number(cfg.max_tokens ?? 2048)));
  const ctxLen = Math.min(131072, Math.max(512, Number(cfg.context_length ?? 8192)));

  if (existing) {
    db.prepare(`
      UPDATE model_configs
      SET temperature = ?, top_p = ?, max_tokens = ?, context_length = ?, updated_at = datetime('now')
      WHERE model_id = ?
    `).run(temp, topP, maxTokens, ctxLen, modelId);
  } else {
    db.prepare(`
      INSERT INTO model_configs (id, model_id, temperature, top_p, max_tokens, context_length)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(crypto.randomUUID(), modelId, temp, topP, maxTokens, ctxLen);
  }
}

export function setModelLoadedState(modelId: string, loaded: boolean): void {
  const db = getDb();
  const model = db.prepare('SELECT id, is_installed FROM models WHERE id = ?').get(modelId) as
    | { id: string; is_installed: number }
    | undefined;
  if (!model) throw new Error('Model not found.');
  if (loaded && !model.is_installed) {
    throw new Error('Cannot load model: model file or local service is not installed.');
  }
  db.prepare("UPDATE models SET is_loaded = ?, updated_at = datetime('now') WHERE id = ?").run(loaded ? 1 : 0, modelId);
}
