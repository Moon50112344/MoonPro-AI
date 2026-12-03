import crypto from 'node:crypto';
import { Router } from 'express';
import { scoreTextSimilarity } from '../../services/embedding-engine/index.ts';
import { type AiMode, InferenceUnavailableError, streamLocalChat } from '../../services/text-engine/index.ts';
import { orchestrateChatTools } from '../../services/text-engine/toolOrchestrator.ts';
import { getDb } from '../database/db.ts';
import { requireAuth } from '../middleware/authMiddleware.ts';
import { createRateLimiter } from '../security/rateLimit.ts';
import { isVersionUnlocked } from '../services/capabilityService.ts';
import { writeLog } from '../services/logger.ts';

const router = Router();
router.use(requireAuth);
const chatLimiter = createRateLimiter({ windowMs: 60_000, max: 60, name: 'chat' });

router.post('/stream', chatLimiter, async (req, res) => {
  const db = getDb();
  const userId = req.authUser!.id;
  const userRole = req.authUser!.role;
  const {
    conversationId,
    message,
    modelId,
    aiMode,
    versionTier = 'moonpro',
    attachmentIds = [],
    regenerateFromMessageId,
    continueLast,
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

  const userSettingsRow = db
    .prepare('SELECT memory_enabled, ai_mode FROM user_settings WHERE user_id = ?')
    .get(userId) as { memory_enabled: number; ai_mode?: string } | undefined;

  const requestedAiMode: AiMode | null =
    aiMode === 'thinking' || aiMode === 'fast' ? aiMode : null;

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
    db.prepare(`
      INSERT INTO conversations (id, user_id, title, version_tier, model_id, ai_mode)
      VALUES (?, ?, ?, 'moonpro', ?, ?)
    `).run(convId, userId, initialTitle, modelId || null, initialMode);
  }

  const convRow = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId) as Record<string, unknown>;
  const effectiveAiMode: AiMode =
    requestedAiMode ||
    (convRow.ai_mode === 'thinking' || convRow.ai_mode === 'fast'
      ? (convRow.ai_mode as AiMode)
      : userSettingsRow?.ai_mode === 'thinking'
        ? 'thinking'
        : 'fast');

  if (requestedAiMode && convRow.ai_mode !== requestedAiMode) {
    db.prepare("UPDATE conversations SET ai_mode = ?, updated_at = datetime('now') WHERE id = ?").run(
      effectiveAiMode,
      convId
    );
  }

  // Handle message persistence before streaming
  let userMessageId: string | null = null;
  if (!regenerateFromMessageId && !continueLast) {
    const cleanMsg = String(message || '').trim();
    if (!cleanMsg && (!Array.isArray(attachmentIds) || attachmentIds.length === 0)) {
      res.status(400).json({ error: 'Message text or attachment is required.', code: 'VALIDATION_ERROR' });
      return;
    }
    userMessageId = crypto.randomUUID();
    db.prepare(`
      INSERT INTO messages (id, conversation_id, role, content, attachments_json)
      VALUES (?, ?, 'user', ?, ?)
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
    // Delete the target assistant message so we cleanly regenerate it
    db.prepare("DELETE FROM messages WHERE id = ? AND conversation_id = ? AND role = 'assistant'").run(
      String(regenerateFromMessageId),
      convId
    );
  }

  // Gather conversation history
  const historyRows = db
    .prepare('SELECT role, content FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC')
    .all(convId) as Array<{ role: string; content: string }>;

  const history = historyRows
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));

  if (continueLast && history.length > 0 && history[history.length - 1].role === 'assistant') {
    history.push({ role: 'user', content: 'Please continue from where you left off.' });
  }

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
  let effectiveModelId = (modelId as string | undefined) || (convRow.model_id ? String(convRow.model_id) : null);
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
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  sendEvent('meta', { conversationId: convId, userMessageId, aiMode: effectiveAiMode });

  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      controller.abort();
    }
  });

  const startedAt = Date.now();

  try {
    const activeUserPrompt = String(message || history[history.length - 1]?.content || '');
    const orchestrated = await orchestrateChatTools({
      userId,
      userRole,
      conversationId: convId,
      modelId: effectiveModelId,
      aiMode: effectiveAiMode,
      prompt: activeUserPrompt,
      attachmentIds: normalizedAttachmentIds,
      allowedAssistantTools,
      onToolEvent: (evt) => {
        if (!controller.signal.aborted) {
          sendEvent('tool', evt as unknown as Record<string, unknown>);
        }
      },
    });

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
        }
      },
      onToken: (token) => {
        sendEvent('token', { token });
      },
    });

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

    const assistantMsgId = crypto.randomUUID();
    db.prepare(`
      INSERT INTO messages (id, conversation_id, role, content, metadata_json)
      VALUES (?, ?, 'assistant', ?, ?)
    `).run(
      assistantMsgId,
      convId,
      result.content,
      JSON.stringify({
        modelId: result.modelId,
        provider: result.provider,
        aiMode: result.aiMode,
        tokensEstimate: result.tokensEstimate,
        durationMs: Date.now() - startedAt,
        toolsUsed: orchestrated.toolsUsed,
        generatedFiles: orchestrated.generatedAssets,
        webSources: orchestrated.webSources,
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
      tokensEstimate: result.tokensEstimate,
      toolsUsed: orchestrated.toolsUsed,
      generatedFiles: orchestrated.generatedAssets,
      webSources: orchestrated.webSources,
    });
    res.end();
  } catch (err) {
    if (controller.signal.aborted) {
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
  }
});

export default router;
