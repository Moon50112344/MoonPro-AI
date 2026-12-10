import crypto from 'node:crypto';
import { Router } from 'express';
import { scoreTextSimilarity } from '../../services/embedding-engine/index.ts';
import { type AiMode, InferenceUnavailableError, streamLocalChat } from '../../services/text-engine/index.ts';
import { type OrchestrationResult, orchestrateChatTools } from '../../services/text-engine/toolOrchestrator.ts';
import { getDb } from '../database/db.ts';
import { requireAuth } from '../middleware/authMiddleware.ts';
import { createRateLimiter } from '../security/rateLimit.ts';
import {
  DEFAULT_AI_VERSION_ID,
  looksLikeAiVersionIdentifier,
  validateSelectableAiVersion,
} from '../services/aiVersionRegistry.ts';
import { isVersionUnlocked } from '../services/capabilityService.ts';
import { writeLog } from '../services/logger.ts';

interface ActiveStreamEntry {
  streamId: string;
  userId: string;
  conversationId: string;
  controller: AbortController;
  partialText: string;
  aiMode: AiMode;
  aiVersion: string;
  modelId: string | null;
  startedAt: number;
  orchestrated: OrchestrationResult | null;
  savedOnStop: boolean;
  stoppedMessageId: string | null;
}

const activeStreams = new Map<string, ActiveStreamEntry>();

function persistStoppedPartialResponse(entry: ActiveStreamEntry): string | null {
  if (entry.savedOnStop) {
    return entry.stoppedMessageId;
  }
  entry.savedOnStop = true;

  if (!entry.partialText || entry.partialText.trim().length === 0) {
    return null;
  }

  try {
    const db = getDb();
    const msgId = crypto.randomUUID();
    db.prepare(`
      INSERT INTO messages (id, conversation_id, role, content, metadata_json, is_active)
      VALUES (?, ?, 'assistant', ?, ?, 1)
    `).run(
      msgId,
      entry.conversationId,
      entry.partialText,
      JSON.stringify({
        modelId: entry.modelId || 'local',
        aiMode: entry.aiMode,
        aiVersion: entry.aiVersion,
        stopped: true,
        durationMs: Date.now() - entry.startedAt,
        toolsUsed: entry.orchestrated?.toolsUsed || [],
        generatedFiles: entry.orchestrated?.generatedAssets || [],
        webSources: entry.orchestrated?.webSources || [],
        mediaJob: entry.orchestrated?.activeMediaJob,
      })
    );
    db.prepare("UPDATE conversations SET updated_at = datetime('now') WHERE id = ?").run(entry.conversationId);
    entry.stoppedMessageId = msgId;
    return msgId;
  } catch (err) {
    writeLog('WARN', 'Failed to persist partial stopped response', {
      conversationId: entry.conversationId,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

const router = Router();
router.use(requireAuth);
const chatLimiter = createRateLimiter({ windowMs: 60_000, max: 60, name: 'chat' });

router.post('/stop', (req, res) => {
  const userId = req.authUser!.id;
  const streamId = String(req.body?.streamId || '').trim();
  if (!streamId) {
    res.status(400).json({ error: 'streamId is required.', code: 'VALIDATION_ERROR' });
    return;
  }

  const entry = activeStreams.get(streamId);
  if (!entry) {
    res.json({ ok: true, stopped: false, messageId: null });
    return;
  }

  if (entry.userId !== userId) {
    res.status(403).json({ error: 'Permission denied for this stream.', code: 'PERMISSION_DENIED' });
    return;
  }

  entry.controller.abort();
  const messageId = persistStoppedPartialResponse(entry);
  res.json({ ok: true, stopped: true, messageId, partialLength: entry.partialText.length });
});

router.post('/stream', chatLimiter, async (req, res) => {
  const db = getDb();
  const userId = req.authUser!.id;
  const userRole = req.authUser!.role;
  const {
    conversationId,
    message,
    modelId,
    aiVersion,
    aiMode,
    versionTier = 'moonpro',
    attachmentIds = [],
    regenerateFromMessageId,
    regenerateAfterEdit,
    continueLast,
    videoDurationSeconds,
    streamId: requestedStreamId,
    temperature,
    maxTokens,
  } = req.body || {};

  // Backend enforcement of product version lock
  if (!isVersionUnlocked(String(versionTier))) {
    res.status(403).json({
      error: `Version "${versionTier}" is currently locked by Moon Studio.`,
      code: 'VERSION_LOCKED',
    });
    return;
  }

  // Backend enforcement of selectable AI version (reject disabled/locked/coming-soon/category versions)
  const rawRequestedVersion =
    aiVersion !== undefined && aiVersion !== null && String(aiVersion).trim() !== ''
      ? String(aiVersion)
      : looksLikeAiVersionIdentifier(modelId)
        ? String(modelId)
        : null;

  if (rawRequestedVersion) {
    const versionCheck = validateSelectableAiVersion(rawRequestedVersion);
    if (!versionCheck.valid) {
      res.status(403).json({
        error: versionCheck.error,
        code: versionCheck.code || 'MODEL_VERSION_UNAVAILABLE',
      });
      return;
    }
  }

  const normalizedUnderlyingModelId =
    modelId && !looksLikeAiVersionIdentifier(String(modelId)) ? String(modelId) : null;

  const userSettingsRow = db
    .prepare('SELECT memory_enabled, ai_mode, ai_version FROM user_settings WHERE user_id = ?')
    .get(userId) as { memory_enabled: number; ai_mode?: string; ai_version?: string } | undefined;

  const requestedAiMode: AiMode | null =
    aiMode === 'thinking' || aiMode === 'fast' ? aiMode : null;
  const requestedAiVersion = rawRequestedVersion
    ? validateSelectableAiVersion(rawRequestedVersion).entry.id
    : null;

  let convId = conversationId ? String(conversationId) : null;
  if (convId) {
    const conv = db.prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?').get(convId, userId) as
      | Record<string, unknown>
      | undefined;
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found.', code: 'NOT_FOUND' });
      return;
    }
  } else {
    convId = crypto.randomUUID();
    const initialTitle = String(message || 'New Conversation').trim().slice(0, 60) || 'New Conversation';
    const initialMode: AiMode =
      requestedAiMode || (userSettingsRow?.ai_mode === 'thinking' ? 'thinking' : 'fast');
    const initialVersion =
      requestedAiVersion ||
      (userSettingsRow?.ai_version && validateSelectableAiVersion(userSettingsRow.ai_version).valid
        ? validateSelectableAiVersion(userSettingsRow.ai_version).entry.id
        : DEFAULT_AI_VERSION_ID);
    db.prepare(`
      INSERT INTO conversations (id, user_id, title, version_tier, model_id, ai_mode, ai_version)
      VALUES (?, ?, ?, 'moonpro', ?, ?, ?)
    `).run(convId, userId, initialTitle, normalizedUnderlyingModelId, initialMode, initialVersion);
  }

  const convRow = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId) as Record<string, unknown>;
  const effectiveAiMode: AiMode =
    requestedAiMode ||
    (convRow.ai_mode === 'thinking' || convRow.ai_mode === 'fast'
      ? (convRow.ai_mode as AiMode)
      : userSettingsRow?.ai_mode === 'thinking'
        ? 'thinking'
        : 'fast');

  const candidateVersion =
    requestedAiVersion ||
    (convRow.ai_version ? String(convRow.ai_version) : null) ||
    (userSettingsRow?.ai_version ? String(userSettingsRow.ai_version) : DEFAULT_AI_VERSION_ID);
  const resolvedVersionEntry = validateSelectableAiVersion(candidateVersion).entry;
  const effectiveAiVersion = resolvedVersionEntry.id;

  if ((requestedAiMode && convRow.ai_mode !== requestedAiMode) || (requestedAiVersion && convRow.ai_version !== effectiveAiVersion)) {
    db.prepare("UPDATE conversations SET ai_mode = ?, ai_version = ?, updated_at = datetime('now') WHERE id = ?").run(
      effectiveAiMode,
      effectiveAiVersion,
      convId
    );
  }

  // Handle message persistence before streaming
  let userMessageId: string | null = null;
  if (!regenerateFromMessageId && !continueLast && !regenerateAfterEdit) {
    const cleanMsg = String(message || '').trim();
    if (!cleanMsg && (!Array.isArray(attachmentIds) || attachmentIds.length === 0)) {
      res.status(400).json({ error: 'Message text or attachment is required.', code: 'VALIDATION_ERROR' });
      return;
    }
    userMessageId = crypto.randomUUID();
    db.prepare(`
      INSERT INTO messages (id, conversation_id, role, content, attachments_json, is_active)
      VALUES (?, ?, 'user', ?, ?, 1)
    `).run(userMessageId, convId, cleanMsg, JSON.stringify(Array.isArray(attachmentIds) ? attachmentIds : []));

    if (convRow.title === 'New Conversation' && cleanMsg) {
      db.prepare("UPDATE conversations SET title = ?, updated_at = datetime('now') WHERE id = ?").run(
        cleanMsg.slice(0, 72),
        convId
      );
    } else {
      db.prepare("UPDATE conversations SET updated_at = datetime('now') WHERE id = ?").run(convId);
    }
  } else if (regenerateFromMessageId) {
    // Archive/deactivate the target assistant message when regenerating cleanly
    db.prepare("UPDATE messages SET is_active = 0, updated_at = datetime('now') WHERE id = ? AND conversation_id = ? AND role = 'assistant'").run(
      String(regenerateFromMessageId),
      convId
    );
  }

  // Gather active branch conversation history only
  const historyRows = db
    .prepare(
      'SELECT role, content FROM messages WHERE conversation_id = ? AND is_active = 1 ORDER BY created_at ASC, rowid ASC'
    )
    .all(convId) as Array<{ role: string; content: string }>;

  const history = historyRows
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));

  if (continueLast && history.length > 0 && history[history.length - 1].role === 'assistant') {
    history.push({ role: 'user', content: 'Please continue from where you left off.' });
  }

  const allUserMessages = history.filter((m) => m.role === 'user').map((m) => m.content);
  const recentUserMessages = allUserMessages.length > 1 ? allUserMessages.slice(0, -1).slice(-6) : [];

  // Project instructions & files if linked
  let projectInstructions: string | undefined;
  const fileContext: Array<{ fileName: string; excerpt: string }> = [];

  if (convRow.project_id) {
    const project = db
      .prepare('SELECT instructions FROM projects WHERE id = ? AND user_id = ?')
      .get(convRow.project_id, userId) as { instructions?: string } | undefined;
    if (project?.instructions) {
      projectInstructions = project.instructions;
    }
    const pFiles = db
      .prepare(
        `SELECT uf.original_name, uf.extracted_text
         FROM project_files pf
         JOIN uploaded_files uf ON uf.id = pf.file_id
         WHERE pf.project_id = ? AND uf.user_id = ?`
      )
      .all(convRow.project_id, userId) as Array<{ original_name: string; extracted_text: string | null }>;
    for (const pf of pFiles) {
      if (pf.extracted_text) {
        fileContext.push({ fileName: pf.original_name, excerpt: pf.extracted_text.slice(0, 4000) });
      }
    }
  }

  // Attached files for this turn
  const normalizedAttachmentIds = Array.isArray(attachmentIds) ? attachmentIds.map(String) : [];
  if (normalizedAttachmentIds.length > 0) {
    const placeholders = normalizedAttachmentIds.map(() => '?').join(',');
    const attached = db
      .prepare(`SELECT original_name, extracted_text FROM uploaded_files WHERE user_id = ? AND id IN (${placeholders})`)
      .all(userId, ...normalizedAttachmentIds) as Array<{ original_name: string; extracted_text: string | null }>;
    for (const f of attached) {
      if (f.extracted_text) {
        fileContext.push({ fileName: f.original_name, excerpt: f.extracted_text.slice(0, 6000) });
      }
    }
  }

  // Custom assistant instructions & tool allowlist if linked
  let assistantInstructions: string | undefined;
  let allowedAssistantTools: string[] | null = null;
  let effectiveModelId = normalizedUnderlyingModelId || (convRow.model_id ? String(convRow.model_id) : null);
  if (convRow.assistant_id) {
    const ast = db
      .prepare('SELECT instructions, model_id, is_enabled FROM custom_assistants WHERE id = ? AND user_id = ?')
      .get(convRow.assistant_id, userId) as { instructions: string; model_id: string | null; is_enabled: number } | undefined;
    if (ast && ast.is_enabled) {
      assistantInstructions = ast.instructions;
      if (!effectiveModelId && ast.model_id) effectiveModelId = ast.model_id;
      const astTools = db
        .prepare('SELECT tool_name FROM assistant_tools WHERE assistant_id = ? AND is_allowed = 1')
        .all(convRow.assistant_id) as Array<{ tool_name: string }>;
      allowedAssistantTools = astTools.map((t) => t.tool_name);
    }
  }

  // Memory retrieval (respecting user privacy/enable toggle)
  const memoryContext: string[] = [];
  if (!userSettingsRow || userSettingsRow.memory_enabled === 1) {
    const queryText = String(message || history[history.length - 1]?.content || '');
    const memRows = db
      .prepare('SELECT content, embedding_json, project_id FROM memories WHERE user_id = ? AND is_active = 1')
      .all(userId) as Array<{ content: string; embedding_json: string | null; project_id: string | null }>;

    const scored = memRows
      .filter((m) => !m.project_id || m.project_id === convRow.project_id)
      .map((m) => ({
        content: m.content,
        score: scoreTextSimilarity(queryText, m.content, m.embedding_json),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);

    for (const s of scored) {
      if (s.score > 0.05 || scored.length <= 2) {
        memoryContext.push(s.content);
      }
    }
  }

  // Start SSE stream
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sendEvent = (event: string, data: Record<string, unknown>) => {
    if (!res.writableEnded) {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    }
  };

  const streamId =
    typeof requestedStreamId === 'string' && requestedStreamId.trim().length > 0
      ? requestedStreamId.trim().slice(0, 80)
      : crypto.randomUUID();

  const controller = new AbortController();
  const startedAt = Date.now();
  const streamEntry: ActiveStreamEntry = {
    streamId,
    userId,
    conversationId: convId,
    controller,
    partialText: '',
    aiMode: effectiveAiMode,
    aiVersion: effectiveAiVersion,
    modelId: effectiveModelId,
    startedAt,
    orchestrated: null,
    savedOnStop: false,
    stoppedMessageId: null,
  };
  activeStreams.set(streamId, streamEntry);

  sendEvent('meta', {
    conversationId: convId,
    userMessageId,
    streamId,
    aiMode: effectiveAiMode,
    aiVersion: effectiveAiVersion,
  });

  res.on('close', () => {
    if (!res.writableEnded) {
      controller.abort();
      persistStoppedPartialResponse(streamEntry);
    }
  });

  try {
    const activeUserPrompt = String(message || history[history.length - 1]?.content || '');
    const orchestrated = await orchestrateChatTools({
      userId,
      userRole,
      conversationId: convId,
      modelId: effectiveModelId,
      aiMode: effectiveAiMode,
      aiVersion: effectiveAiVersion,
      prompt: activeUserPrompt,
      recentUserMessages,
      attachmentIds: normalizedAttachmentIds,
      allowedAssistantTools,
      videoDurationSeconds: typeof videoDurationSeconds === 'number' ? videoDurationSeconds : undefined,
      signal: controller.signal,
      onToolEvent: (evt) => {
        if (!controller.signal.aborted) {
          sendEvent('tool', evt as unknown as Record<string, unknown>);
        }
      },
    });
    streamEntry.orchestrated = orchestrated;

    if (controller.signal.aborted) {
      const stoppedMsgId = persistStoppedPartialResponse(streamEntry);
      sendEvent('done', {
        conversationId: convId,
        messageId: stoppedMsgId || '',
        modelId: effectiveModelId || 'local',
        aiMode: effectiveAiMode,
        aiVersion: effectiveAiVersion,
        stopped: true,
        toolsUsed: orchestrated.toolsUsed,
        generatedFiles: orchestrated.generatedAssets,
        webSources: orchestrated.webSources,
      });
      res.end();
      return;
    }

    // Handle direct tool/media orchestrations (image generation, video job launch, or explicit version gate notice)
    if (orchestrated.directAssistantResponse) {
      const directText = orchestrated.directAssistantResponse;
      streamEntry.partialText = directText;
      sendEvent('token', { token: directText });

      const assistantMsgId = crypto.randomUUID();
      db.prepare(`
        INSERT INTO messages (id, conversation_id, role, content, metadata_json, is_active)
        VALUES (?, ?, 'assistant', ?, ?, 1)
      `).run(
        assistantMsgId,
        convId,
        directText,
        JSON.stringify({
          modelId: effectiveModelId || 'local-media',
          provider: 'moonpro-local',
          aiMode: effectiveAiMode,
          aiVersion: effectiveAiVersion,
          taskCategory: orchestrated.taskCategory,
          durationMs: Date.now() - startedAt,
          toolsUsed: orchestrated.toolsUsed,
          generatedFiles: orchestrated.generatedAssets,
          webSources: orchestrated.webSources,
          mediaJob: orchestrated.activeMediaJob,
        })
      );

      db.prepare("UPDATE conversations SET updated_at = datetime('now') WHERE id = ?").run(convId);
      db.prepare(`
        INSERT INTO usage_records (id, user_id, endpoint, action_type, tokens_estimate, duration_ms, status_code)
        VALUES (?, ?, '/api/chat/stream', 'chat_inference', ?, ?, 200)
      `).run(crypto.randomUUID(), userId, Math.ceil(directText.length / 4), Date.now() - startedAt);

      sendEvent('done', {
        conversationId: convId,
        messageId: assistantMsgId,
        modelId: effectiveModelId || 'local-media',
        provider: 'moonpro-local',
        aiMode: effectiveAiMode,
        aiVersion: effectiveAiVersion,
        tokensEstimate: Math.ceil(directText.length / 4),
        toolsUsed: orchestrated.toolsUsed,
        generatedFiles: orchestrated.generatedAssets,
        webSources: orchestrated.webSources,
        mediaJob: orchestrated.activeMediaJob,
        stopped: false,
      });
      res.end();
      return;
    }

    const combinedFileContext = [...fileContext, ...orchestrated.extraFileContext];

    if (orchestrated.toolsUsed.length > 0 && !controller.signal.aborted) {
      sendEvent('tool', {
        toolId: 'synthesis',
        toolName: 'Answer Synthesis',
        status: 'running',
        label: 'Preparing answer...',
      });
    }

    let emittedThinkingComplete = false;
    const result = await streamLocalChat({
      messages: history,
      modelId: effectiveModelId,
      aiMode: effectiveAiMode,
      aiVersion: effectiveAiVersion,
      taskCategory: orchestrated.taskCategory,
      taskRestrictions: orchestrated.restrictions,
      projectInstructions,
      assistantInstructions,
      memoryContext,
      fileContext: combinedFileContext,
      toolContext: orchestrated.toolContext,
      temperature: typeof temperature === 'number' ? temperature : undefined,
      maxTokens: typeof maxTokens === 'number' ? maxTokens : undefined,
      signal: controller.signal,
      onReasoningProgress: (phase) => {
        if (controller.signal.aborted) return;
        if (phase === 'analyzing') {
          sendEvent('tool', {
            toolId: 'reasoning',
            toolName: 'Thinking Mode',
            status: 'running',
            label: 'Analyzing information...',
          });
        } else if (phase === 'preparing') {
          emittedThinkingComplete = true;
          sendEvent('tool', {
            toolId: 'reasoning',
            toolName: 'Thinking Mode',
            status: 'completed',
            label: 'Preparing answer...',
          });
        } else if (phase === 'validating') {
          sendEvent('tool', {
            toolId: 'code_validation',
            toolName: 'Code Validator',
            status: 'running',
            label: 'Validating generated code...',
          });
        }
      },
      onToken: (token) => {
        streamEntry.partialText += token;
        sendEvent('token', { token });
      },
    });

    if (controller.signal.aborted) {
      if (result.content && result.content.length > streamEntry.partialText.length) {
        streamEntry.partialText = result.content;
      }
      const stoppedMsgId = persistStoppedPartialResponse(streamEntry);
      sendEvent('done', {
        conversationId: convId,
        messageId: stoppedMsgId || '',
        modelId: result.modelId,
        provider: result.provider,
        aiMode: result.aiMode,
        aiVersion: effectiveAiVersion,
        stopped: true,
        toolsUsed: orchestrated.toolsUsed,
        generatedFiles: orchestrated.generatedAssets,
        webSources: orchestrated.webSources,
      });
      res.end();
      return;
    }

    if (result.validationSummary && !controller.signal.aborted) {
      sendEvent('tool', {
        toolId: 'code_validation',
        toolName: 'Code Validator',
        status: result.validationSummary.valid ? 'completed' : 'failed',
        label: result.validationSummary.repaired
          ? 'Code validated & refined'
          : result.validationSummary.valid
            ? 'Code & SVG validated'
            : 'Validation finished with warnings',
      });
    }

    if (orchestrated.toolsUsed.length > 0 && !controller.signal.aborted) {
      sendEvent('tool', {
        toolId: 'synthesis',
        toolName: 'Answer Synthesis',
        status: 'completed',
        label: 'Answer ready',
      });
    }
    if (effectiveAiMode === 'thinking' && !emittedThinkingComplete && !controller.signal.aborted) {
      sendEvent('tool', {
        toolId: 'reasoning',
        toolName: 'Thinking Mode',
        status: 'completed',
        label: 'Thinking complete',
      });
    }

    const finalToolsUsed = [...orchestrated.toolsUsed];
    if (result.validationSummary) {
      finalToolsUsed.push({
        toolId: 'code_validation',
        label: result.validationSummary.repaired
          ? 'Code validated & refined'
          : result.validationSummary.valid
            ? 'Code & SVG validated'
            : 'Validation completed',
        status: result.validationSummary.valid ? 'completed' : 'failed',
      });
    }

    const assistantMsgId = crypto.randomUUID();
    db.prepare(`
      INSERT INTO messages (id, conversation_id, role, content, metadata_json, is_active)
      VALUES (?, ?, 'assistant', ?, ?, 1)
    `).run(
      assistantMsgId,
      convId,
      result.content,
      JSON.stringify({
        modelId: result.modelId,
        provider: result.provider,
        aiMode: result.aiMode,
        aiVersion: effectiveAiVersion,
        tokensEstimate: result.tokensEstimate,
        durationMs: Date.now() - startedAt,
        toolsUsed: finalToolsUsed,
        generatedFiles: orchestrated.generatedAssets,
        webSources: orchestrated.webSources,
        validationSummary: result.validationSummary,
      })
    );

    db.prepare("UPDATE conversations SET updated_at = datetime('now') WHERE id = ?").run(convId);
    db.prepare(`
      INSERT INTO usage_records (id, user_id, endpoint, action_type, tokens_estimate, duration_ms, status_code)
      VALUES (?, ?, '/api/chat/stream', 'chat_inference', ?, ?, 200)
    `).run(crypto.randomUUID(), userId, result.tokensEstimate, Date.now() - startedAt);

    sendEvent('done', {
      conversationId: convId,
      messageId: assistantMsgId,
      modelId: result.modelId,
      provider: result.provider,
      aiMode: result.aiMode,
      aiVersion: effectiveAiVersion,
      tokensEstimate: result.tokensEstimate,
      toolsUsed: finalToolsUsed,
      generatedFiles: orchestrated.generatedAssets,
      webSources: orchestrated.webSources,
      validationSummary: result.validationSummary,
      finalContent: result.validationSummary?.repaired ? result.content : undefined,
      stopped: false,
    });
    res.end();
  } catch (err) {
    if (controller.signal.aborted) {
      persistStoppedPartialResponse(streamEntry);
      res.end();
      return;
    }
    const isUnavailable = err instanceof InferenceUnavailableError;
    const code = isUnavailable ? err.code : 'GENERATION_ERROR';
    const msg = err instanceof Error ? err.message : 'Local inference failed.';
    const remediation = isUnavailable ? err.remediation : 'Inspect server logs and local model configuration.';

    writeLog('WARN', 'Chat inference error', { userId, convId, code, message: msg });
    sendEvent('error', {
      conversationId: convId,
      code,
      error: msg,
      remediation,
    });
    res.end();
  } finally {
    activeStreams.delete(streamId);
  }
});

export default router;
