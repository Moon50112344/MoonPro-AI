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
import { getImageGenerationCapabilities } from '../image-generation/index.ts';
import { extractTextWithOcr } from '../ocr/index.ts';
import { getVideoGenerationCapabilities } from '../video-generation/index.ts';
import { analyzeImageLocally } from '../vision-engine/index.ts';
import {
  fetchAndExtractWebpage,
  researchAndCompareSources,
  shouldUseWebSearch,
  type WebCitationSource,
} from '../web-research/index.ts';
import type { AiMode } from './index.ts';

export type TaskCategory101 =
  | 'creative_svg_html'
  | 'code_generation'
  | 'web_research_fact'
  | 'calculation_date'
  | 'document_analysis'
  | 'image_ocr_vision'
  | 'data_analysis'
  | 'file_generation'
  | 'general_qa';

export interface PromptAnalysis101 {
  taskCategory: TaskCategory101;
  categoryLabel: string;
  restrictions: string[];
  needsWebSearch: boolean;
  webQuery: string;
}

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

export interface OrchestrationResult {
  toolContext: ExecutedToolContext[];
  toolsUsed: Array<{ toolId: string; label: string; status: 'completed' | 'failed' | 'unavailable' }>;
  extraFileContext: Array<{ fileName: string; excerpt: string }>;
  generatedAssets: GeneratedAssetRecord[];
  webSources: WebCitationSource[];
  taskCategory?: TaskCategory101;
  restrictions?: string[];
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

export function analyzePromptFor101(
  prompt: string,
  options: {
    hasImages?: boolean;
    hasTabular?: boolean;
    hasDocuments?: boolean;
    hasFileIntent?: boolean;
    hasUrl?: boolean;
    hasCalculation?: boolean;
  } = {}
): PromptAnalysis101 {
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

  const isHtmlSvgCreative =
    (/\bsvg\b/i.test(clean) && (/\bhtml\b/i.test(clean) || /\b(illustration|art|drawing|graphic|fish|scene|logo|badge|diagram|landscape)\b/i.test(clean))) ||
    (/\bhtml\b/i.test(clean) && /\b(illustration|drawing|art|artwork|vector)\b/i.test(clean));

  const isCodeRequest =
    !options.hasFileIntent &&
    /\b(write|create|generate|build|make|refactor|debug|fix|implement|show)\b[\s\S]{0,60}\b(code|python|javascript|typescript|html|css|svg|sql|bash|java|kotlin|c\+\+|cpp|php|function|script|algorithm|component|snippet)\b/i.test(
      clean
    );

  if (isHtmlSvgCreative && !options.hasFileIntent) {
    restrictions.push('inlineCodeOnly');
    if (!restrictions.includes('svgOnly') && /\bsvg\b/i.test(clean)) {
      restrictions.push('svgOnly');
    }
    return {
      taskCategory: 'creative_svg_html',
      categoryLabel: 'Creative HTML & SVG Design',
      restrictions,
      needsWebSearch: !options.hasUrl,
      webQuery: buildCreativeResearchQuery(clean),
    };
  }

  if (options.hasImages) {
    return {
      taskCategory: 'image_ocr_vision',
      categoryLabel: 'Image Analysis & OCR',
      restrictions,
      needsWebSearch: !options.hasUrl && shouldUseWebSearch(clean).needed,
      webQuery: shouldUseWebSearch(clean).query || clean,
    };
  }

  if (options.hasTabular) {
    return {
      taskCategory: 'data_analysis',
      categoryLabel: 'Dataset & Spreadsheet Analysis',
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

  if (options.hasFileIntent) {
    const searchDecision = shouldUseWebSearch(clean);
    return {
      taskCategory: 'file_generation',
      categoryLabel: 'File & Project Generation',
      restrictions,
      needsWebSearch: !options.hasUrl && searchDecision.needed,
      webQuery: searchDecision.query || clean,
    };
  }

  const baseSearch = shouldUseWebSearch(clean);
  const factualLookupCue =
    /\b(what\s+is|who\s+is|when\s+did|where\s+is|how\s+does|compare|differences?\s+between|overview\s+of|history\s+of|statistics|benchmark|specification)\b/i.test(
      clean
    ) && !options.hasCalculation && !isCodeRequest;

  if (baseSearch.needed || (factualLookupCue && clean.length >= 18)) {
    restrictions.push('citeSources');
    return {
      taskCategory: 'web_research_fact',
      categoryLabel: 'Web Research & Verification',
      restrictions,
      needsWebSearch: !options.hasUrl,
      webQuery: baseSearch.query || clean,
    };
  }

  if (isCodeRequest) {
    restrictions.push('inlineCodeOnly');
    return {
      taskCategory: 'code_generation',
      categoryLabel: 'Code Synthesis & Validation',
      restrictions,
      needsWebSearch: false,
      webQuery: '',
    };
  }

  if (options.hasCalculation) {
    return {
      taskCategory: 'calculation_date',
      categoryLabel: 'Exact Calculation',
      restrictions,
      needsWebSearch: false,
      webQuery: '',
    };
  }

  return {
    taskCategory: 'general_qa',
    categoryLabel: 'General Reasoning',
    restrictions,
    needsWebSearch: false,
    webQuery: '',
  };
}

export async function orchestrateChatTools(options: {
  userId: string;
  userRole: 'user' | 'admin';
  conversationId?: string | null;
  modelId?: string | null;
  aiMode?: AiMode;
  aiVersion?: string | null;
  prompt: string;
  attachmentIds: string[];
  allowedAssistantTools?: string[] | null;
  onToolEvent?: (event: ToolProgressEvent) => void;
}): Promise<OrchestrationResult> {
  const toolContext: ExecutedToolContext[] = [];
  const toolsUsed: OrchestrationResult['toolsUsed'] = [];
  const extraFileContext: Array<{ fileName: string; excerpt: string }> = [];
  const generatedAssets: GeneratedAssetRecord[] = [];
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
  if (calcMatch) {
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
  if (/\b(search\s+(my\s+)?(previous|past)\s+(chats|conversations)|what\s+did\s+we\s+discuss\s+about)\b/i.test(prompt)) {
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

  // 4. Detect File Generation & Intent Analysis (MoonPro 1.0.1 vs 1.0.0)
  const fileIntent = detectFileGenerationIntent(prompt);
  const urlMatch = prompt.match(/https?:\/\/[^\s<>"')]+/i);

  const analysis101 = isUpgraded101
    ? analyzePromptFor101(prompt, {
        hasImages,
        hasTabular,
        hasDocuments,
        hasFileIntent: Boolean(fileIntent),
        hasUrl: Boolean(urlMatch),
        hasCalculation: Boolean(calcMatch),
      })
    : null;

  if (isUpgraded101 && analysis101) {
    recordStatus('intent_analysis', 'Intent Analyzer', 'completed', `Classified: ${analysis101.categoryLabel}`);
  }

  const searchDecision = shouldUseWebSearch(prompt);
  const wantsWebSearch = Boolean(fileIntent?.wantsWebResearchFirst) ||
    (!urlMatch && (isUpgraded101 ? Boolean(analysis101?.needsWebSearch) : searchDecision.needed));

  let combinedResearchSummary = '';

  if (urlMatch || wantsWebSearch) {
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
          (isUpgraded101 && analysis101?.webQuery ? analysis101.webQuery : searchDecision.query) ||
          prompt;
        const maxOpen =
          isUpgraded101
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
              options.onToolEvent?.({
                toolId: 'web_search',
                toolName: 'Web Search',
                status: 'running',
                label,
                detail,
              });
            },
          });

          let effectiveBundle = bundle;
          if (
            !effectiveBundle.networkUnavailable &&
            effectiveBundle.hits.length === 0 &&
            analysis101?.taskCategory === 'creative_svg_html' &&
            cleanQuery.toLowerCase() !== 'scalable vector graphics'
          ) {
            effectiveBundle = await researchAndCompareSources('Scalable Vector Graphics', {
              maxSourcesToOpen: maxOpen,
              onStep: (label, detail) => {
                options.onToolEvent?.({
                  toolId: 'web_search',
                  toolName: 'Web Search',
                  status: 'running',
                  label,
                  detail,
                });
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

  // 5. Execute File Generation / Project Bundle tool chain ONLY when explicitly requested
  if (fileIntent) {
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

  // 6. Honest capability notification ONLY for non-code raster image or video requests
  const isCodeVisualIllustration = /\b(svg|html|css|canvas|code)\b/i.test(prompt);
  if (
    !isCodeVisualIllustration &&
    /\b(generate|create|draw|make)\s+(an?\s+)?(image|picture|photo|illustration)\b/i.test(prompt)
  ) {
    const imgCap = await getImageGenerationCapabilities();
    if (!imgCap.available) {
      toolContext.push({
        toolId: 'image_generation',
        toolName: 'Image Generation Status',
        summary: `Image generation is not available (${imgCap.status}: ${imgCap.reason}). State this limitation clearly and honestly without pretending to generate an image.`,
      });
      recordStatus('image_generation', 'Image Generation', 'unavailable', 'Image engine unavailable');
    }
  } else if (
    !isCodeVisualIllustration &&
    /\b(generate|create|make)\s+(a\s+)?(video|clip|animation)\b/i.test(prompt)
  ) {
    const vidCap = await getVideoGenerationCapabilities();
    if (!vidCap.available) {
      toolContext.push({
        toolId: 'video_generation',
        toolName: 'Video Generation Status',
        summary: `Video generation is not available (${vidCap.status}: ${vidCap.reason}). State this limitation clearly and honestly without pretending to generate a video.`,
      });
      recordStatus('video_generation', 'Video Generation', 'unavailable', 'Video engine unavailable');
    }
  }

  return {
    toolContext,
    toolsUsed,
    extraFileContext,
    generatedAssets,
    webSources,
    taskCategory: analysis101?.taskCategory,
    restrictions: analysis101?.restrictions,
  };
}
