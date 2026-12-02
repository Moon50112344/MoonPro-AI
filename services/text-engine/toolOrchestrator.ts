import path from 'node:path';
import { getDb } from '../../backend/database/db.ts';
import { writeLog } from '../../backend/services/logger.ts';
import { validateToolInvocation } from '../../backend/services/toolManager.ts';
import { tryDetectAndCalculateFromPrompt } from '../calculator/index.ts';
import { analyzeDataset, loadTabularDataset } from '../data-analysis/index.ts';
import { extractTextWithOcr } from '../ocr/index.ts';
import { analyzeImageLocally } from '../vision-engine/index.ts';
import { fetchAndExtractWebpage, searchPublicWeb } from '../web-research/index.ts';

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
}

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff']);
const TABULAR_EXTS = new Set(['.csv', '.xlsx', '.xls']);

export async function orchestrateChatTools(options: {
  userId: string;
  userRole: 'user' | 'admin';
  prompt: string;
  attachmentIds: string[];
  allowedAssistantTools?: string[] | null;
  onToolEvent?: (event: ToolProgressEvent) => void;
}): Promise<OrchestrationResult> {
  const toolContext: ExecutedToolContext[] = [];
  const toolsUsed: OrchestrationResult['toolsUsed'] = [];
  const extraFileContext: Array<{ fileName: string; excerpt: string }> = [];
  const prompt = options.prompt.trim();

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

  // 1. Calculator check (arithmetic, percentages, scientific math, unit conversions)
  const calcMatch = tryDetectAndCalculateFromPrompt(prompt);
  if (calcMatch) {
    const perm = await validateToolInvocation({
      toolName: 'calculator',
      userRole: options.userRole,
      allowedAssistantTools: options.allowedAssistantTools,
    });
    if (perm.allowed) {
      options.onToolEvent?.({
        toolId: 'calculator',
        toolName: 'Calculator & Unit Converter',
        status: 'running',
        label: 'Calculating exact result...',
      });
      toolContext.push({
        toolId: 'calculator',
        toolName: 'Calculator',
        summary: `Expression: ${calcMatch.normalizedExpression}\nVerified Exact Result: ${calcMatch.formattedResult} (${calcMatch.method})`,
      });
      recordStatus('calculator', 'Calculator & Unit Converter', 'completed', `Calculated: ${calcMatch.formattedResult}`);
    } else {
      recordStatus('calculator', 'Calculator & Unit Converter', 'unavailable', 'Calculator disabled for this session');
    }
  }

  // 2. Inspect attached files for OCR, Vision, and Tabular Dataset profiling
  if (options.attachmentIds.length > 0) {
    const db = getDb();
    const placeholders = options.attachmentIds.map(() => '?').join(',');
    const attached = db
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

    for (const file of attached) {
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
  }

  // 3. Web search or URL inspection when explicitly asked or a public URL is included
  const urlMatch = prompt.match(/https?:\/\/[^\s<>"')]+/i);
  const wantsWebSearch =
    !urlMatch &&
    /\b(search\s+(the\s+)?web|look\s+up\s+online|web\s+search|find\s+sources|latest\s+news)\b/i.test(prompt);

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
          label: 'Reading public webpage...',
        });
        try {
          const page = await fetchAndExtractWebpage(urlMatch[0]);
          toolContext.push({
            toolId: 'web_search',
            toolName: 'Web Research',
            summary: `Source Title: ${page.title}\nURL: ${page.url}\nExcerpt:\n${page.textContent.slice(0, 3500)}`,
          });
          recordStatus('web_search', 'Web Research', 'completed', `Read ${new URL(page.url).hostname}`);
        } catch (err) {
          toolContext.push({
            toolId: 'web_search',
            toolName: 'Web Research',
            summary: `Web fetch failed for ${urlMatch[0]}: ${err instanceof Error ? err.message : 'Unable to reach URL'}`,
          });
          recordStatus('web_search', 'Web Research', 'failed', 'Unable to fetch requested URL');
        }
      } else {
        const cleanQuery = prompt
          .replace(/\b(search\s+(the\s+)?web\s*(for)?|look\s+up\s+online|web\s+search\s*(for)?)\b/gi, '')
          .trim() || prompt;
        options.onToolEvent?.({
          toolId: 'web_search',
          toolName: 'Web Research',
          status: 'running',
          label: 'Searching public web...',
        });
        try {
          const hits = await searchPublicWeb(cleanQuery);
          if (hits.length > 0) {
            const formatted = hits
              .slice(0, 5)
              .map((h, i) => `${i + 1}. ${h.title} — ${h.url}\n   ${h.snippet}`)
              .join('\n');
            toolContext.push({
              toolId: 'web_search',
              toolName: 'Web Research',
              summary: `Public web search results for "${cleanQuery}":\n${formatted}`,
            });
            recordStatus('web_search', 'Web Research', 'completed', `Found ${hits.length} web sources`);
          } else {
            toolContext.push({
              toolId: 'web_search',
              toolName: 'Web Research',
              summary: `No public search results returned for "${cleanQuery}".`,
            });
            recordStatus('web_search', 'Web Research', 'completed', 'No public web results matched');
          }
        } catch {
          toolContext.push({
            toolId: 'web_search',
            toolName: 'Web Research',
            summary: 'Public web search could not be reached right now; inform the user honestly without fabricating citations.',
          });
          recordStatus('web_search', 'Web Research', 'failed', 'Web search unreachable');
        }
      }
    }
  }

  // 4. Honest capability notification if user asks for locked/unavailable multimodal generation
  if (/\b(generate|create|draw|make)\s+(an?\s+)?(image|picture|photo|illustration)\b/i.test(prompt)) {
    const imgPerm = await validateToolInvocation({ toolName: 'image_generation', userRole: options.userRole });
    if (!imgPerm.allowed) {
      toolContext.push({
        toolId: 'image_generation',
        toolName: 'Image Generation Status',
        summary: `Image generation is not available (${imgPerm.reason}). State this limitation honestly instead of pretending to generate an image.`,
      });
    }
  } else if (/\b(generate|create|make)\s+(a\s+)?(video|clip|animation)\b/i.test(prompt)) {
    const vidPerm = await validateToolInvocation({ toolName: 'video_generation', userRole: options.userRole });
    if (!vidPerm.allowed) {
      toolContext.push({
        toolId: 'video_generation',
        toolName: 'Video Generation Status',
        summary: `Video generation is not available (${vidPerm.reason}). State this limitation honestly instead of pretending to generate a video.`,
      });
    }
  }

  return { toolContext, toolsUsed, extraFileContext };
}
