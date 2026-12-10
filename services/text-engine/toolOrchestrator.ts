import path from 'node:path';
import { getDb } from '../../backend/database/db.ts';
import { DEFAULT_AI_VERSION_ID, validateSelectableAiVersion } from '../../backend/services/aiVersionRegistry.ts';
import { writeLog } from '../../backend/services/logger.ts';
import { validateToolInvocation } from '../../backend/services/toolManager.ts';
import { tryDetectAndCalculateFromPrompt } from '../calculator/index.ts';
import { analyzeDataset, loadTabularDataset } from '../data-analysis/index.ts';
import type { GeneratedAssetRecord } from '../file-generation/index.ts';
import {
  detectFileGenerationIntent,
  generateProjectBundleFromPrompt,
  generateSingleFileFromPrompt,
} from '../file-generation/llmContentGenerator.ts';
import {
  enqueueImageGenerationJob,
  type GeneratedImageAsset,
  getImageGenerationCapabilities,
} from '../image-generation/index.ts';
import { extractTextWithOcr } from '../ocr/index.ts';
import {
  enqueueVideoGenerationJob,
  getVideoGenerationCapabilities,
  MAX_VIDEO_DURATION_SECONDS,
  validateVideoDurationSeconds,
} from '../video-generation/index.ts';
import { analyzeImageLocally } from '../vision-engine/index.ts';
import {
  fetchAndExtractWebpage,
  researchAndCompareSources,
  shouldUseWebSearch,
  type WebCitationSource,
} from '../web-research/index.ts';
import type { AiMode } from './index.ts';

export type TaskCategory =
  | 'general_conversation'
  | 'web_search'
  | 'image_generation'
  | 'video_generation'
  | 'code_generation'
  | 'file_generation'
  | 'html_generation'
  | 'creative_svg_html'
  | 'python_generation'
  | 'javascript_generation'
  | 'document_analysis'
  | 'image_understanding'
  | 'data_analysis'
  | 'tool_execution'
  | 'other';

// Backward-compatible type alias
export type TaskCategory101 = TaskCategory;

export interface PromptAnalysisResult {
  taskCategory: TaskCategory;
  categoryLabel: string;
  restrictions: string[];
  needsWebSearch: boolean;
  webQuery: string;
  requestedVideoDurationSeconds?: number;
  videoDurationError?: string;
  resolvedPrompt?: string;
}

export type PromptAnalysis101 = PromptAnalysisResult;

export interface ToolProgressEvent {
  toolId: string;
  toolName: string;
  status: 'running' | 'completed' | 'failed' | 'unavailable';
  label: string;
  detail?: string;
}

export interface ExecutedToolContext {
  toolId: string;
  toolName: string;
  summary: string;
}

export interface ActiveMediaJobInfo {
  id: string;
  jobType: 'image_generation' | 'video_generation';
  status: string;
  progress: number;
  prompt: string;
  durationSeconds?: number;
}

export interface OrchestrationResult {
  toolContext: ExecutedToolContext[];
  toolsUsed: Array<{ toolId: string; label: string; status: 'completed' | 'failed' | 'unavailable' }>;
  extraFileContext: Array<{ fileName: string; excerpt: string }>;
  generatedAssets: Array<GeneratedAssetRecord | GeneratedImageAsset>;
  webSources: WebCitationSource[];
  taskCategory: TaskCategory;
  restrictions: string[];
  directAssistantResponse?: string;
  activeMediaJob?: ActiveMediaJobInfo;
}

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff']);
const TABULAR_EXTS = new Set(['.csv', '.xlsx', '.xls']);

function buildCreativeResearchQuery(prompt: string): string {
  const cleaned = prompt
    .replace(
      /\b(please|create|generate|make|build|write|beautiful|pretty|nice|stunning|detailed|illustration|drawing|artwork|art|html|svg|css|using|with|only|do\s+not\s+use|don't\s+use|without|icons?|emojis?)\b/gi,
      ' '
    )
    .replace(/[^a-zA-Z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const subjectWords = cleaned.split(/\s+/).filter((w) => w.length >= 2).slice(0, 3);
  if (subjectWords.length > 0) {
    return `${subjectWords.join(' ')} SVG vector`;
  }
  return 'Scalable Vector Graphics';
}

export function extractRequestedVideoDurationFromPrompt(prompt: string): {
  specified: boolean;
  durationSeconds: number;
  error?: string;
} {
  const clean = prompt.trim();
  // Match "90 minutes", "1.5 hours", "30 seconds", "30s", "10 sec", "2 min", "3601s"
  const hourMatch = clean.match(/\b(\d+(?:\.\d+)?)\s*(hours?|hrs?|h)\b/i);
  if (hourMatch) {
    const secs = Math.round(Number(hourMatch[1]) * 3600);
    const check = validateVideoDurationSeconds(secs);
    return { specified: true, durationSeconds: check.valid ? check.durationSeconds : secs, error: check.error };
  }

  const minMatch = clean.match(/\b(\d+(?:\.\d+)?)\s*(minutes?|mins?|m)\b/i);
  if (minMatch) {
    const secs = Math.round(Number(minMatch[1]) * 60);
    const check = validateVideoDurationSeconds(secs);
    return { specified: true, durationSeconds: check.valid ? check.durationSeconds : secs, error: check.error };
  }

  const secMatch = clean.match(/\b(-?\d+(?:\.\d+)?)\s*(seconds?|secs?|s)\b/i);
  if (secMatch) {
    const secs = Number(secMatch[1]);
    const check = validateVideoDurationSeconds(secs);
    return { specified: true, durationSeconds: check.valid ? check.durationSeconds : secs, error: check.error };
  }

  return { specified: false, durationSeconds: 10 };
}

function isContextualFollowUp(prompt: string): boolean {
  const clean = prompt.trim();
  if (clean.length > 140) return false;
  return /\b(make\s+it|use\s+the\s+same|same\s+style|more\s+detailed|change\s+the|replace\s+the|add\s+animation|animate\s+it|make\s+it\s+longer|try\s+again|refine\s+it|update\s+it)\b/i.test(
    clean
  );
}

function detectPriorIntentFromHistory(recentUserMessages: string[]): TaskCategory | null {
  for (let i = recentUserMessages.length - 1; i >= 0; i--) {
    const msg = recentUserMessages[i];
    if (!msg || isContextualFollowUp(msg)) continue;
    const prev = analyzePromptIntent(msg, {});
    if (prev.taskCategory !== 'general_conversation' && prev.taskCategory !== 'other') {
      return prev.taskCategory;
    }
  }
  return null;
}

export function analyzePromptIntent(
  prompt: string,
  options: {
    hasImages?: boolean;
    hasTabular?: boolean;
    hasDocuments?: boolean;
    hasFileIntent?: boolean;
    hasUrl?: boolean;
    hasCalculation?: boolean;
    hasConversationSearch?: boolean;
    recentUserMessages?: string[];
  } = {}
): PromptAnalysisResult {
  const clean = prompt.trim();
  const restrictions: string[] = [];

  if (/\bsvg\s+only\b|\busing\s+svg\s+only\b|\bonly\s+svg\b/i.test(clean)) {
    restrictions.push('svgOnly');
  }
  if (/\b(no|do\s+not\s+use|don't\s+use|without)\s+(any\s+)?(icon|icons|icon\s+librar\w*|fontawesome|lucide)\b/i.test(clean)) {
    restrictions.push('noIcons', 'noEmoji');
  }
  if (/\b(no|do\s+not\s+use|don't\s+use|without)\s+(any\s+)?emojis?\b/i.test(clean) && !restrictions.includes('noEmoji')) {
    restrictions.push('noEmoji');
  }

  // 1. Explicit HTML / Creative SVG+HTML requests must NEVER fall into image generation or inherit stale image refusals
  const hasExplicitHtml = /\b(html|html5|webpage|web\s*page|landing\s*page)\b/i.test(clean);
  const hasExplicitSvg = /\bsvg\b/i.test(clean);
  const hasExplicitPython = /\b(python|py3|pandas|numpy|flask|fastapi|django)\b/i.test(clean);
  const hasExplicitJs = /\b(javascript|js|typescript|ts|node\.js|react|vue|dom)\b/i.test(clean);
  const hasExplicitCodeVerb =
    /\b(write|create|generate|build|make|refactor|debug|fix|implement|show|give\s+me|output|code)\b/i.test(clean);

  const isHtmlSvgCreative =
    !options.hasFileIntent &&
    ((hasExplicitSvg && (hasExplicitHtml || /\b(illustration|art|drawing|graphic|fish|scene|logo|badge|diagram|landscape)\b/i.test(clean))) ||
      (hasExplicitHtml && /\b(illustration|drawing|art|artwork|vector)\b/i.test(clean)));

  if (isHtmlSvgCreative) {
    restrictions.push('inlineCodeOnly');
    if (!restrictions.includes('svgOnly') && hasExplicitSvg) {
      restrictions.push('svgOnly');
    }
    return {
      taskCategory: 'creative_svg_html',
      categoryLabel: 'HTML Generation (SVG)',
      restrictions,
      needsWebSearch: !options.hasUrl,
      webQuery: buildCreativeResearchQuery(clean),
    };
  }

  // 2. Explicit File / ZIP project intent
  if (options.hasFileIntent) {
    const searchDecision = shouldUseWebSearch(clean);
    return {
      taskCategory: 'file_generation',
      categoryLabel: 'File Generation',
      restrictions,
      needsWebSearch: !options.hasUrl && searchDecision.needed,
      webQuery: searchDecision.query || clean,
    };
  }

  // 3. Explicit HTML generation ("CREATE HTML NOW.", "Ohhhh. Ok create HTML", "write an HTML page")
  if (hasExplicitHtml && (hasExplicitCodeVerb || /\bhtml\s+now\b/i.test(clean))) {
    restrictions.push('inlineCodeOnly');
    return {
      taskCategory: 'html_generation',
      categoryLabel: 'HTML Generation',
      restrictions,
      needsWebSearch: false,
      webQuery: '',
    };
  }

  // 4. Explicit Video Generation ("create a 30s video...", "generate an animation clip...")
  const videoVerbPattern =
    /\b(generate|create|make|render|produce|animate)\b[\s\S]{0,45}\b(videos?|clips?|animations?|movies?|reels?|mp4)\b|\btext[- ]to[- ]video\b/i;
  if (!hasExplicitHtml && !hasExplicitPython && !hasExplicitJs && videoVerbPattern.test(clean)) {
    const dur = extractRequestedVideoDurationFromPrompt(clean);
    return {
      taskCategory: 'video_generation',
      categoryLabel: 'Video Generation',
      restrictions,
      needsWebSearch: false,
      webQuery: '',
      requestedVideoDurationSeconds: dur.durationSeconds,
      videoDurationError: dur.error,
      resolvedPrompt: clean,
    };
  }

  // 5. Explicit Image Generation (supports adjectives, plurals, & draw/paint cues: "Create Roblox images", "Create a glowing blue moon crest", "draw a sunset cat")
  const imageVerbPattern =
    /\b(generate|create|draw|make|render|paint|design|produce)\b[\s\S]{0,45}\b(images?|pictures?|photos?|illustrations?|artworks?|portraits?|wallpapers?|thumbnails?|avatars?|drawings?|paintings?|sketches?|renders?|posters?|banners?|logos?|crests?|emblems?)\b|\btext[- ]to[- ]image\b|\b(draw|paint)\s+(a|an|the|me)\s+[a-z0-9]/i;
  if (
    !hasExplicitHtml &&
    !hasExplicitSvg &&
    !hasExplicitPython &&
    !hasExplicitJs &&
    !/\b(code|css|snippet|diagram|flowchart|schema|uml|chart)\b/i.test(clean) &&
    imageVerbPattern.test(clean)
  ) {
    return {
      taskCategory: 'image_generation',
      categoryLabel: 'Image Generation',
      restrictions,
      needsWebSearch: false,
      webQuery: '',
      resolvedPrompt: clean,
    };
  }

  // 6. Language-specific & general inline Code Generation
  if (hasExplicitPython && hasExplicitCodeVerb) {
    restrictions.push('inlineCodeOnly');
    return {
      taskCategory: 'python_generation',
      categoryLabel: 'Python Generation',
      restrictions,
      needsWebSearch: false,
      webQuery: '',
    };
  }

  if (hasExplicitJs && hasExplicitCodeVerb) {
    restrictions.push('inlineCodeOnly');
    return {
      taskCategory: 'javascript_generation',
      categoryLabel: 'JavaScript Generation',
      restrictions,
      needsWebSearch: false,
      webQuery: '',
    };
  }

  const isCodeRequest =
    /\b(write|create|generate|build|make|refactor|debug|fix|implement|show|output)\b[\s\S]{0,60}\b(code|css|sql|bash|shell|cmd|bat|java|kotlin|c\+\+|cpp|php|function|script|algorithm|component|snippet|program|regex)\b/i.test(
      clean
    );

  if (isCodeRequest) {
    restrictions.push('inlineCodeOnly');
    return {
      taskCategory: 'code_generation',
      categoryLabel: 'Code Generation',
      restrictions,
      needsWebSearch: false,
      webQuery: '',
    };
  }

  // 7. Contextual Follow-ups ("Make it more detailed", "Use the same style", "Add animation", "Change the fish to a dragon")
  if (isContextualFollowUp(clean) && options.recentUserMessages && options.recentUserMessages.length > 0) {
    const priorCat = detectPriorIntentFromHistory(options.recentUserMessages);
    if (priorCat === 'image_generation' || priorCat === 'video_generation' || priorCat === 'html_generation' || priorCat === 'creative_svg_html') {
      const priorPrompts = options.recentUserMessages.filter((m) => m.trim() && !isContextualFollowUp(m));
      const baseSubject = priorPrompts[priorPrompts.length - 1] || clean;
      if (/\badd\s+animation\b/i.test(clean) && priorCat === 'image_generation') {
        const dur = extractRequestedVideoDurationFromPrompt(clean);
        return {
          taskCategory: 'video_generation',
          categoryLabel: 'Video Generation',
          restrictions,
          needsWebSearch: false,
          webQuery: '',
          requestedVideoDurationSeconds: dur.durationSeconds,
          resolvedPrompt: `${baseSubject}, ${clean}`,
        };
      }
      return {
        taskCategory: priorCat,
        categoryLabel:
          priorCat === 'image_generation'
            ? 'Image Generation'
            : priorCat === 'video_generation'
              ? 'Video Generation'
              : 'HTML Generation',
        restrictions: priorCat === 'html_generation' || priorCat === 'creative_svg_html' ? ['inlineCodeOnly'] : [],
        needsWebSearch: false,
        webQuery: '',
        requestedVideoDurationSeconds: priorCat === 'video_generation' ? extractRequestedVideoDurationFromPrompt(clean).durationSeconds : undefined,
        resolvedPrompt: `${baseSubject}. Follow-up adjustment: ${clean}`,
      };
    }
  }

  // 8. Attachment modalities & Tool Execution
  if (options.hasImages) {
    return {
      taskCategory: 'image_understanding',
      categoryLabel: 'Image Understanding',
      restrictions,
      needsWebSearch: !options.hasUrl && shouldUseWebSearch(clean).needed,
      webQuery: shouldUseWebSearch(clean).query || clean,
    };
  }

  if (options.hasTabular) {
    return {
      taskCategory: 'data_analysis',
      categoryLabel: 'Data Analysis',
      restrictions,
      needsWebSearch: !options.hasUrl && shouldUseWebSearch(clean).needed,
      webQuery: shouldUseWebSearch(clean).query || clean,
    };
  }

  if (options.hasDocuments) {
    return {
      taskCategory: 'document_analysis',
      categoryLabel: 'Document Analysis',
      restrictions,
      needsWebSearch: !options.hasUrl && shouldUseWebSearch(clean).needed,
      webQuery: shouldUseWebSearch(clean).query || clean,
    };
  }

  if (options.hasCalculation || options.hasConversationSearch) {
    return {
      taskCategory: 'tool_execution',
      categoryLabel: 'Tool Execution',
      restrictions,
      needsWebSearch: false,
      webQuery: '',
    };
  }

  // 9. Web Search & URL reading
  const isSimpleArithmeticQuestion = /\b(what\s+is|calculate|compute|evaluate)\s+[-+]?\d+(?:\.\d+)?\s*[\+\-\*\/\^%x×÷]\s*[-+]?\d+/i.test(
    clean
  );
  const baseSearch = isSimpleArithmeticQuestion ? { needed: false, query: '' } : shouldUseWebSearch(clean);
  const factualLookupCue =
    !isSimpleArithmeticQuestion &&
    /\b(what\s+is|who\s+is|when\s+did|where\s+is|how\s+does|compare|differences?\s+between|overview\s+of|history\s+of|statistics|benchmark|specification)\b/i.test(
      clean
    ) &&
    !options.hasCalculation &&
    !isCodeRequest;

  if (options.hasUrl || baseSearch.needed || (factualLookupCue && clean.length >= 18)) {
    restrictions.push('citeSources');
    return {
      taskCategory: 'web_search',
      categoryLabel: 'Web Search',
      restrictions,
      needsWebSearch: !options.hasUrl,
      webQuery: baseSearch.query || clean,
    };
  }

  // 10. Conversational greetings / general reasoning vs Other
  if (
    /^(hi|hello|hey|good\s+(morning|afternoon|evening)|thanks?|thank\s+you|who\s+are\s+you|how\s+are\s+you|what\s+can\s+you\s+do|chào|xin\s+chào)\b/i.test(
      clean
    ) ||
    clean.length >= 4
  ) {
    return {
      taskCategory: 'general_conversation',
      categoryLabel: 'General Conversation',
      restrictions,
      needsWebSearch: false,
      webQuery: '',
    };
  }

  return {
    taskCategory: 'other',
    categoryLabel: 'Other',
    restrictions,
    needsWebSearch: false,
    webQuery: '',
  };
}

// Keep existing export name working for existing imports/tests
export function analyzePromptFor101(
  prompt: string,
  options: {
    hasImages?: boolean;
    hasTabular?: boolean;
    hasDocuments?: boolean;
    hasFileIntent?: boolean;
    hasUrl?: boolean;
    hasCalculation?: boolean;
    hasConversationSearch?: boolean;
    recentUserMessages?: string[];
  } = {}
): PromptAnalysisResult {
  return analyzePromptIntent(prompt, options);
}

export async function orchestrateChatTools(options: {
  userId: string;
  userRole: 'user' | 'admin';
  conversationId?: string | null;
  modelId?: string | null;
  aiMode?: AiMode;
  aiVersion?: string | null;
  prompt: string;
  recentUserMessages?: string[];
  attachmentIds: string[];
  allowedAssistantTools?: string[] | null;
  videoDurationSeconds?: number;
  signal?: AbortSignal;
  onToolEvent?: (event: ToolProgressEvent) => void;
}): Promise<OrchestrationResult> {
  const toolContext: ExecutedToolContext[] = [];
  const toolsUsed: OrchestrationResult['toolsUsed'] = [];
  const extraFileContext: Array<{ fileName: string; excerpt: string }> = [];
  const generatedAssets: Array<GeneratedAssetRecord | GeneratedImageAsset> = [];
  const webSources: WebCitationSource[] = [];
  const prompt = options.prompt.trim();
  const aiMode: AiMode = options.aiMode === 'thinking' ? 'thinking' : 'fast';

  const versionValidation = validateSelectableAiVersion(options.aiVersion || DEFAULT_AI_VERSION_ID);
  const versionEntry = versionValidation.entry;
  const isUpgraded101 = versionEntry.id === 'moonpro-1.0.1';

  const recordStatus = (
    toolId: string,
    toolName: string,
    status: 'completed' | 'failed' | 'unavailable',
    label: string,
    detail?: string
  ) => {
    toolsUsed.push({ toolId, label, status });
    options.onToolEvent?.({ toolId, toolName, status, label, detail });
  };

  // Pre-inspect attachment types for classification
  let attachedRows: Array<{ id: string; original_name: string; storage_path: string; mime_type: string }> = [];
  if (options.attachmentIds.length > 0) {
    const db = getDb();
    const placeholders = options.attachmentIds.map(() => '?').join(',');
    attachedRows = db
      .prepare(
        `SELECT id, original_name, storage_path, mime_type
         FROM uploaded_files
         WHERE user_id = ? AND id IN (${placeholders})`
      )
      .all(options.userId, ...options.attachmentIds) as Array<{
      id: string;
      original_name: string;
      storage_path: string;
      mime_type: string;
    }>;
  }

  const hasImages = attachedRows.some(
    (f) => IMAGE_EXTS.has(path.extname(f.original_name).toLowerCase()) || f.mime_type.startsWith('image/')
  );
  const hasTabular = attachedRows.some((f) => TABULAR_EXTS.has(path.extname(f.original_name).toLowerCase()));
  const hasDocuments = attachedRows.length > 0 && !hasImages && !hasTabular;

  // 1. Calculator & Date Calculator check
  const calcMatch = tryDetectAndCalculateFromPrompt(prompt);
  if (calcMatch && !options.signal?.aborted) {
    const toolKey = calcMatch.method === 'date_calculation' ? 'date_calculator' : 'calculator';
    const toolLabel = calcMatch.method === 'date_calculation' ? 'Date Calculator' : 'Calculator & Unit Converter';
    const perm = await validateToolInvocation({
      toolName: toolKey,
      userRole: options.userRole,
      allowedAssistantTools: options.allowedAssistantTools,
    });
    if (perm.allowed) {
      options.onToolEvent?.({
        toolId: toolKey,
        toolName: toolLabel,
        status: 'running',
        label: calcMatch.method === 'date_calculation' ? 'Calculating exact date...' : 'Calculating exact result...',
      });
      toolContext.push({
        toolId: toolKey,
        toolName: toolLabel,
        summary: `Expression: ${calcMatch.normalizedExpression}\nVerified Exact Result: ${calcMatch.formattedResult} (${calcMatch.method})`,
      });
      recordStatus(toolKey, toolLabel, 'completed', `Calculated: ${calcMatch.formattedResult}`);
    } else {
      recordStatus(toolKey, toolLabel, 'unavailable', `${toolLabel} disabled for this session`);
    }
  }

  // 2. Inspect attached files for OCR, Vision, and Tabular Dataset profiling
  for (const file of attachedRows) {
    if (options.signal?.aborted) break;
    const ext = path.extname(file.original_name).toLowerCase();
    const isImage = IMAGE_EXTS.has(ext) || file.mime_type.startsWith('image/');
    const isTabular = TABULAR_EXTS.has(ext);

    if (isImage) {
      const ocrPerm = await validateToolInvocation({
        toolName: 'ocr',
        userRole: options.userRole,
        allowedAssistantTools: options.allowedAssistantTools,
      });
      if (ocrPerm.allowed) {
        options.onToolEvent?.({
          toolId: 'ocr',
          toolName: 'OCR Image Text Extractor',
          status: 'running',
          label: `Extracting text from ${file.original_name}...`,
        });
        try {
          const ocrRes = await extractTextWithOcr(file.storage_path);
          extraFileContext.push({
            fileName: `${file.original_name} (OCR Text)`,
            excerpt: ocrRes.text || '(No readable printed text detected in this image.)',
          });
          toolContext.push({
            toolId: 'ocr',
            toolName: 'OCR Extractor',
            summary: `Extracted ${ocrRes.charCount} characters from image "${file.original_name}".`,
          });
          recordStatus('ocr', 'OCR Image Text Extractor', 'completed', `Extracted text from ${file.original_name}`);
        } catch (err) {
          writeLog('WARN', 'Chat OCR tool failed', { file: file.original_name, error: String(err) });
          recordStatus('ocr', 'OCR Image Text Extractor', 'failed', `Could not read text from ${file.original_name}`);
        }
      }

      const vlmPerm = await validateToolInvocation({
        toolName: 'image_understanding',
        userRole: options.userRole,
        allowedAssistantTools: options.allowedAssistantTools,
      });
      if (vlmPerm.allowed) {
        try {
          const vlm = await analyzeImageLocally({
            imagePath: file.storage_path,
            prompt: prompt || 'Describe this image clearly.',
          });
          if (vlm.analysis) {
            extraFileContext.push({
              fileName: `${file.original_name} (Visual Analysis)`,
              excerpt: vlm.analysis.slice(0, 4000),
            });
            recordStatus('image_understanding', 'Image Understanding', 'completed', `Analyzed ${file.original_name}`);
          }
        } catch {
          // Normal when no VLM model is installed; OCR already ran if available
        }
      }
    }

    if (isTabular) {
      const dataPerm = await validateToolInvocation({
        toolName: 'python_data_analysis',
        userRole: options.userRole,
        allowedAssistantTools: options.allowedAssistantTools,
      });
      if (dataPerm.allowed) {
        options.onToolEvent?.({
          toolId: 'python_data_analysis',
          toolName: 'Data Analysis',
          status: 'running',
          label: `Profiling spreadsheet ${file.original_name}...`,
        });
        try {
          const rows = loadTabularDataset(file.storage_path, file.original_name);
          const profile = analyzeDataset(rows, { cleanEmpty: true });
          const colSummary = profile.columns
            .map(
              (c) =>
                `- ${c.name} (${c.type}, nonNull=${c.nonNullCount}, unique=${c.uniqueCount}${c.mean !== undefined ? `, min=${c.min}, mean=${c.mean}, median=${c.median}, max=${c.max}` : ''})`
            )
            .join('\n');
          toolContext.push({
            toolId: 'python_data_analysis',
            toolName: 'Data Analysis',
            summary: `Dataset "${file.original_name}": ${profile.rowCount} rows, ${profile.columnCount} columns.\nColumns:\n${colSummary}`,
          });
          recordStatus('python_data_analysis', 'Data Analysis', 'completed', `Analyzed ${file.original_name}`);
        } catch {
          recordStatus('python_data_analysis', 'Data Analysis', 'failed', `Unable to profile ${file.original_name}`);
        }
      }
    }
  }

  // 3. Conversation history search if requested
  const hasConversationSearch =
    /\b(search\s+(my\s+)?(previous|past)\s+(chats|conversations)|what\s+did\s+we\s+discuss\s+about)\b/i.test(prompt);
  if (hasConversationSearch && !options.signal?.aborted) {
    const convPerm = await validateToolInvocation({
      toolName: 'conversation_search',
      userRole: options.userRole,
      allowedAssistantTools: options.allowedAssistantTools,
    });
    if (convPerm.allowed) {
      options.onToolEvent?.({
        toolId: 'conversation_search',
        toolName: 'Conversation Search',
        status: 'running',
        label: 'Searching workspace conversation history...',
      });
      const topicWords = prompt
        .replace(/^.*?\b(about|for)\b/i, '')
        .trim()
        .split(/\s+/)
        .filter((w) => w.length > 2)
        .slice(0, 3);
      const db = getDb();
      const term = topicWords.join(' ');
      const rows = term
        ? (db
            .prepare(
              `SELECT c.title, m.role, m.content, m.created_at
               FROM messages m
               JOIN conversations c ON c.id = m.conversation_id
               WHERE c.user_id = ? AND c.id != COALESCE(?, '') AND m.content LIKE ?
               ORDER BY m.created_at DESC
               LIMIT 5`
            )
            .all(options.userId, options.conversationId || '', `%${term}%`) as Array<{
            title: string;
            role: string;
            content: string;
            created_at: string;
          }>)
        : [];
      toolContext.push({
        toolId: 'conversation_search',
        toolName: 'Conversation Search',
        summary:
          rows.length > 0
            ? `Matching past conversation snippets:\n${rows.map((r, i) => `${i + 1}. [${r.title} | ${r.role}]: ${r.content.slice(0, 320)}`).join('\n')}`
            : 'No prior messages matched that topic in your workspace.',
      });
      recordStatus('conversation_search', 'Conversation Search', 'completed', `Found ${rows.length} past references`);
    }
  }

  // 4. Unified Intent Classification (both 1.0.0 and 1.0.1 benefit from accurate routing)
  const fileIntent = detectFileGenerationIntent(prompt);
  const urlMatch = prompt.match(/https?:\/\/[^\s<>"')]+/i);

  const intentAnalysis = analyzePromptIntent(prompt, {
    hasImages,
    hasTabular,
    hasDocuments,
    hasFileIntent: Boolean(fileIntent),
    hasUrl: Boolean(urlMatch),
    hasCalculation: Boolean(calcMatch),
    hasConversationSearch,
    recentUserMessages: options.recentUserMessages,
  });

  if (isUpgraded101) {
    recordStatus('intent_analysis', 'Intent Analyzer', 'completed', `Classified: ${intentAnalysis.categoryLabel}`);
  }

  // 5. Image Generation routing (MoonPro 1.0.1 vs MoonPro 1.0.0)
  if (intentAnalysis.taskCategory === 'image_generation' && !options.signal?.aborted) {
    if (!versionEntry.capabilities.image_generation) {
      recordStatus('image_generation', 'Image Generation', 'unavailable', 'Requires MoonPro 1.0.1');
      return {
        toolContext,
        toolsUsed,
        extraFileContext,
        generatedAssets,
        webSources,
        taskCategory: intentAnalysis.taskCategory,
        restrictions: intentAnalysis.restrictions,
        directAssistantResponse:
          `Image generation is not supported in **${versionEntry.display_name}**.\n\nSwitch the AI Version selector to **MoonPro 1.0.1** to generate images directly in chat.`,
      };
    }

    const imgPerm = await validateToolInvocation({
      toolName: 'image_generation',
      userRole: options.userRole,
      allowedAssistantTools: options.allowedAssistantTools,
    });
    if (!imgPerm.allowed) {
      recordStatus('image_generation', 'Image Generation', 'unavailable', imgPerm.reason || 'Image generation disabled');
      return {
        toolContext,
        toolsUsed,
        extraFileContext,
        generatedAssets,
        webSources,
        taskCategory: intentAnalysis.taskCategory,
        restrictions: intentAnalysis.restrictions,
        directAssistantResponse: `Image generation is currently disabled: ${imgPerm.reason || 'Disabled by administrator.'}`,
      };
    }

    const imagePrompt = intentAnalysis.resolvedPrompt || prompt;
    options.onToolEvent?.({
      toolId: 'image_generation',
      toolName: 'Image Generation',
      status: 'running',
      label: 'Queueing local MoonPro 1.0.1 image generation...',
      detail: imagePrompt.slice(0, 80),
    });

    try {
      const cap = await getImageGenerationCapabilities();
      if (!cap.available) {
        recordStatus('image_generation', 'Image Generation', 'unavailable', cap.reason);
        return {
          toolContext,
          toolsUsed,
          extraFileContext,
          generatedAssets,
          webSources,
          taskCategory: intentAnalysis.taskCategory,
          restrictions: intentAnalysis.restrictions,
          directAssistantResponse: `Unable to generate the requested image because the host hardware or runtime cannot run local diffusion: ${cap.reason}`,
        };
      }

      const job = enqueueImageGenerationJob(options.userId, {
        prompt: imagePrompt,
        width: 384,
        height: 384,
        steps: 6,
        count: 1,
        conversationId: options.conversationId,
      });

      recordStatus('image_generation', 'Image Generation', 'completed', 'Started local image generation');
      return {
        toolContext,
        toolsUsed,
        extraFileContext,
        generatedAssets,
        webSources,
        taskCategory: intentAnalysis.taskCategory,
        restrictions: intentAnalysis.restrictions,
        activeMediaJob: {
          id: job.id,
          jobType: 'image_generation',
          status: job.status,
          progress: job.progress,
          prompt: imagePrompt,
        },
        directAssistantResponse: `Started local image generation for: **${imagePrompt}**.\n\nTrack live progress, cancel, preview, or download directly below once finished.`,
      };
    } catch (err) {
      if (options.signal?.aborted) throw err;
      const msg = err instanceof Error ? err.message : 'Image generation failed.';
      recordStatus('image_generation', 'Image Generation', 'failed', 'Image generation failed');
      return {
        toolContext,
        toolsUsed,
        extraFileContext,
        generatedAssets,
        webSources,
        taskCategory: intentAnalysis.taskCategory,
        restrictions: intentAnalysis.restrictions,
        directAssistantResponse: `Image generation failed honestly due to a runtime error: ${msg}`,
      };
    }
  }

  // 6. Video Generation routing (MoonPro 1.0.1 vs MoonPro 1.0.0)
  if (intentAnalysis.taskCategory === 'video_generation' && !options.signal?.aborted) {
    if (!versionEntry.capabilities.video_generation) {
      recordStatus('video_generation', 'Video Generation', 'unavailable', 'Requires MoonPro 1.0.1');
      return {
        toolContext,
        toolsUsed,
        extraFileContext,
        generatedAssets,
        webSources,
        taskCategory: intentAnalysis.taskCategory,
        restrictions: intentAnalysis.restrictions,
        directAssistantResponse:
          `Video generation is not supported in **${versionEntry.display_name}**.\n\nSwitch the AI Version selector to **MoonPro 1.0.1** to generate videos (10s, 30s, 60s, or custom up to 3600s).`,
      };
    }

    const explicitDurationCheck =
      options.videoDurationSeconds !== undefined && options.videoDurationSeconds !== null
        ? validateVideoDurationSeconds(options.videoDurationSeconds)
        : null;

    const effectiveDurationError =
      intentAnalysis.videoDurationError ||
      (explicitDurationCheck && !explicitDurationCheck.valid ? explicitDurationCheck.error : undefined);

    if (effectiveDurationError) {
      recordStatus('video_generation', 'Video Generation', 'failed', 'Invalid video duration');
      return {
        toolContext,
        toolsUsed,
        extraFileContext,
        generatedAssets,
        webSources,
        taskCategory: intentAnalysis.taskCategory,
        restrictions: intentAnalysis.restrictions,
        directAssistantResponse: `Unable to start video generation: ${effectiveDurationError} Choose a preset (10s, 30s, 60s) or a custom duration between 1 and ${MAX_VIDEO_DURATION_SECONDS} seconds (60 minutes).`,
      };
    }

    const vidPerm = await validateToolInvocation({
      toolName: 'video_generation',
      userRole: options.userRole,
      allowedAssistantTools: options.allowedAssistantTools,
    });
    if (!vidPerm.allowed) {
      recordStatus('video_generation', 'Video Generation', 'unavailable', vidPerm.reason || 'Video generation disabled');
      return {
        toolContext,
        toolsUsed,
        extraFileContext,
        generatedAssets,
        webSources,
        taskCategory: intentAnalysis.taskCategory,
        restrictions: intentAnalysis.restrictions,
        directAssistantResponse: `Video generation is currently disabled: ${vidPerm.reason || 'Disabled by administrator.'}`,
      };
    }

    const videoPrompt = intentAnalysis.resolvedPrompt || prompt;
    const durationSeconds =
      intentAnalysis.requestedVideoDurationSeconds ||
      (explicitDurationCheck?.valid ? explicitDurationCheck.durationSeconds : 10);

    options.onToolEvent?.({
      toolId: 'video_generation',
      toolName: 'Video Generation',
      status: 'running',
      label: `Queueing ${durationSeconds}s video job...`,
    });

    const cap = await getVideoGenerationCapabilities();
    if (!cap.available) {
      recordStatus('video_generation', 'Video Generation', 'unavailable', cap.reason);
      return {
        toolContext,
        toolsUsed,
        extraFileContext,
        generatedAssets,
        webSources,
        taskCategory: intentAnalysis.taskCategory,
        restrictions: intentAnalysis.restrictions,
        directAssistantResponse: `Unable to generate the requested video: ${cap.reason}`,
      };
    }

    const job = enqueueVideoGenerationJob(options.userId, {
      prompt: videoPrompt,
      durationSeconds,
      conversationId: options.conversationId,
    });
    recordStatus('video_generation', 'Video Generation', 'completed', `Started ${durationSeconds}s video job`);

    return {
      toolContext,
      toolsUsed,
      extraFileContext,
      generatedAssets,
      webSources,
      taskCategory: intentAnalysis.taskCategory,
      restrictions: intentAnalysis.restrictions,
      activeMediaJob: {
        id: job.id,
        jobType: 'video_generation',
        status: job.status,
        progress: job.progress,
        prompt: videoPrompt,
        durationSeconds,
      },
      directAssistantResponse: `Started **${durationSeconds}s** local video generation for: **${videoPrompt}**.\n\nTrack live rendering progress, cancel, preview, or download directly below once finished.`,
    };
  }

  // 7. Web Search / URL Extraction
  const searchDecision = shouldUseWebSearch(prompt);
  const wantsWebSearch =
    Boolean(fileIntent?.wantsWebResearchFirst) ||
    (!urlMatch && (isUpgraded101 ? intentAnalysis.needsWebSearch : searchDecision.needed));

  let combinedResearchSummary = '';

  if ((urlMatch || wantsWebSearch) && !options.signal?.aborted) {
    const webPerm = await validateToolInvocation({
      toolName: 'web_search',
      userRole: options.userRole,
      allowedAssistantTools: options.allowedAssistantTools,
    });
    if (webPerm.allowed) {
      if (urlMatch) {
        options.onToolEvent?.({
          toolId: 'web_search',
          toolName: 'Web Research',
          status: 'running',
          label: 'Reading sources...',
          detail: urlMatch[0],
        });
        try {
          const page = await fetchAndExtractWebpage(urlMatch[0]);
          const host = new URL(page.finalUrl).hostname.replace(/^www\./, '');
          webSources.push({
            title: page.title || host,
            url: page.finalUrl,
            domain: host,
            snippet: page.excerpt,
            accessStatus: page.accessStatus,
            statusNote: page.statusNote,
          });
          options.onToolEvent?.({
            toolId: 'web_search',
            toolName: 'Web Research',
            status: 'running',
            label: 'Analyzing information...',
            detail: host,
          });
          const statusMsg = page.statusNote ? `\nAccess Note: ${page.statusNote}` : '';
          combinedResearchSummary = `Source Title: ${page.title}\nURL: ${page.finalUrl}\nAccess Status: ${page.accessStatus}${statusMsg}\nExtracted Content:\n${page.textContent.slice(0, aiMode === 'thinking' ? 5000 : 3500)}`;
          toolContext.push({
            toolId: 'web_search',
            toolName: 'Website Reader',
            summary: `${combinedResearchSummary}\n\nCite this exact clickable link in Markdown: [${page.title}](${page.finalUrl}).`,
          });
          recordStatus('web_search', 'Website Reader', 'completed', `Read ${host}`);
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Unable to reach URL';
          combinedResearchSummary = `Web fetch failed for ${urlMatch[0]}: ${msg}`;
          toolContext.push({
            toolId: 'web_search',
            toolName: 'Website Reader',
            summary: `${combinedResearchSummary}. Explain this honest access failure without fabricating webpage content.`,
          });
          recordStatus('web_search', 'Website Reader', 'failed', 'Unable to read requested URL');
        }
      } else {
        const cleanQuery =
          fileIntent?.researchQuery ||
          (isUpgraded101 && intentAnalysis.webQuery ? intentAnalysis.webQuery : searchDecision.query) ||
          prompt;
        const maxOpen = isUpgraded101
          ? aiMode === 'thinking'
            ? versionEntry.inference_config.webSourcesThinking
            : versionEntry.inference_config.webSourcesFast
          : aiMode === 'thinking'
            ? 3
            : 2;

        try {
          const bundle = await researchAndCompareSources(cleanQuery, {
            maxSourcesToOpen: maxOpen,
            onStep: (label, detail) => {
              if (!options.signal?.aborted) {
                options.onToolEvent?.({
                  toolId: 'web_search',
                  toolName: 'Web Search',
                  status: 'running',
                  label,
                  detail,
                });
              }
            },
          });

          let effectiveBundle = bundle;
          if (
            !effectiveBundle.networkUnavailable &&
            effectiveBundle.hits.length === 0 &&
            intentAnalysis.taskCategory === 'creative_svg_html' &&
            cleanQuery.toLowerCase() !== 'scalable vector graphics' &&
            !options.signal?.aborted
          ) {
            effectiveBundle = await researchAndCompareSources('Scalable Vector Graphics', {
              maxSourcesToOpen: maxOpen,
              onStep: (label, detail) => {
                if (!options.signal?.aborted) {
                  options.onToolEvent?.({
                    toolId: 'web_search',
                    toolName: 'Web Search',
                    status: 'running',
                    label,
                    detail,
                  });
                }
              },
            });
          }

          if (effectiveBundle.networkUnavailable) {
            combinedResearchSummary = `Web search failed because internet search endpoints are unreachable: ${effectiveBundle.note || 'network error'}.`;
            toolContext.push({
              toolId: 'web_search',
              toolName: 'Web Search',
              summary: `${combinedResearchSummary} Inform the user clearly about this connectivity limitation without fabricating URLs or search results.`,
            });
            recordStatus('web_search', 'Web Search', 'failed', 'Web search unreachable');
          } else if (effectiveBundle.hits.length > 0) {
            webSources.push(...effectiveBundle.citations);
            const hitText = effectiveBundle.hits
              .slice(0, 5)
              .map((h, i) => `${i + 1}. ${h.title} (${h.url})${h.snippet ? `: ${h.snippet}` : ''}`)
              .join('\n');
            const excerptLimit = aiMode === 'thinking' ? 1400 : 900;
            const extractedText = effectiveBundle.sources
              .map(
                (s) =>
                  `Source: ${s.title} (${s.finalUrl}) [status=${s.accessStatus}]\n${s.statusNote ? `Note: ${s.statusNote}\n` : ''}${s.textContent.slice(0, excerptLimit)}`
              )
              .join('\n\n');
            combinedResearchSummary = `Query: ${effectiveBundle.query}\nProviders: ${effectiveBundle.providersUsed.join(', ') || 'Public web search'}\nRetrieved At: ${effectiveBundle.retrievedAt}\n\nTop Search Results:\n${hitText}\n\nExtracted Source Pages:\n${extractedText}`;
            toolContext.push({
              toolId: 'web_search',
              toolName: 'Web Search',
              summary: combinedResearchSummary,
            });
            recordStatus('web_search', 'Web Search', 'completed', `Reviewed ${effectiveBundle.hits.length} public sources`);
          } else {
            combinedResearchSummary = `No public web search results matched "${cleanQuery}".`;
            toolContext.push({
              toolId: 'web_search',
              toolName: 'Web Search',
              summary: `${combinedResearchSummary} State honestly that no matching public web results were found without fabricating links.`,
            });
            recordStatus('web_search', 'Web Search', 'completed', 'No matching web results');
          }
        } catch (err) {
          combinedResearchSummary = `Public web search failed: ${err instanceof Error ? err.message : 'Network unavailable'}`;
          toolContext.push({
            toolId: 'web_search',
            toolName: 'Web Search',
            summary: `${combinedResearchSummary}. Inform the user honestly without fabricating citations.`,
          });
          recordStatus('web_search', 'Web Search', 'failed', 'Web search failed');
        }
      }
    } else {
      recordStatus('web_search', 'Web Search', 'unavailable', webPerm.reason || 'Web search disabled');
    }
  }

  // 8. Execute File Generation / Project Bundle tool chain ONLY when explicitly requested
  if (fileIntent && !options.signal?.aborted) {
    const filePerm = await validateToolInvocation({
      toolName: 'file_generation',
      userRole: options.userRole,
      allowedAssistantTools: options.allowedAssistantTools,
    });
    if (filePerm.allowed) {
      if (fileIntent.kind === 'project') {
        options.onToolEvent?.({
          toolId: 'file_generation',
          toolName: 'Project Packager',
          status: 'running',
          label: 'Generating project files...',
          detail: fileIntent.projectName,
        });
        try {
          const bundle = await generateProjectBundleFromPrompt({
            userId: options.userId,
            conversationId: options.conversationId,
            prompt,
            intent: fileIntent,
            modelId: options.modelId,
          });
          generatedAssets.push(...bundle.files, bundle.archive);
          const names = [
            ...bundle.files.map((f) => `${f.fileName} (${f.sizeBytes} bytes)`),
            `${bundle.archive.fileName} (${bundle.archive.sizeBytes} bytes)`,
          ].join(', ');
          toolContext.push({
            toolId: 'file_generation',
            toolName: 'Project Packager',
            summary: `Generated multi-file project bundle successfully. Exact created downloadable files attached to this message: ${names}. Summarize these files clearly for the user; do NOT fabricate any server paths.${fileIntent.wantsInlineCodeToo ? ' Also include key code snippets in fenced Markdown blocks as requested.' : ''}`,
          });
          recordStatus('file_generation', 'Project Packager', 'completed', `Generated ${bundle.archive.fileName}`);
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Project generation failed';
          writeLog('WARN', 'Chat project generation failed', { error: msg });
          toolContext.push({
            toolId: 'file_generation',
            toolName: 'Project Packager',
            summary: `Project file generation encountered an error: ${msg}. Explain this honestly.`,
          });
          recordStatus('file_generation', 'Project Packager', 'failed', 'Project file generation failed');
        }
      } else {
        options.onToolEvent?.({
          toolId: 'file_generation',
          toolName: 'File Generator',
          status: 'running',
          label: 'Generating file...',
          detail: fileIntent.fileName,
        });
        try {
          const asset = await generateSingleFileFromPrompt({
            userId: options.userId,
            conversationId: options.conversationId,
            prompt,
            intent: fileIntent,
            modelId: options.modelId,
            researchContext: combinedResearchSummary || undefined,
          });
          generatedAssets.push(asset);
          toolContext.push({
            toolId: 'file_generation',
            toolName: 'File Generator',
            summary: `Generated downloadable file "${asset.fileName}" (${asset.format.toUpperCase()}, ${asset.sizeBytes} bytes) and attached it directly to this response. Briefly explain what the file contains and mention its exact filename "${asset.fileName}". Do not invent server paths.${fileIntent.wantsInlineCodeToo ? ' Also display the generated code inside a properly formatted Markdown code block.' : ''}`,
          });
          recordStatus('file_generation', 'File Generator', 'completed', `Generated ${asset.fileName}`);
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'File generation failed';
          writeLog('WARN', 'Chat file generation failed', { format: fileIntent.format, error: msg });
          toolContext.push({
            toolId: 'file_generation',
            toolName: 'File Generator',
            summary: `Generating "${fileIntent.fileName}" failed: ${msg}. Inform the user honestly without pretending a file was saved.`,
          });
          recordStatus('file_generation', 'File Generator', 'failed', `Failed to generate ${fileIntent.fileName}`);
        }
      }
    } else {
      recordStatus('file_generation', 'File Generator', 'unavailable', filePerm.reason || 'File generation disabled');
    }
  }

  return {
    toolContext,
    toolsUsed,
    extraFileContext,
    generatedAssets,
    webSources,
    taskCategory: intentAnalysis.taskCategory,
    restrictions: intentAnalysis.restrictions,
  };
}
