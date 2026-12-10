import { PATHS } from '../config/env.ts';
import { getSystemPrompt, getSystemPromptForAiVersion } from './promptService.ts';

export type AiVersionAvailability =
  | 'available'
  | 'coming_soon'
  | 'locked'
  | 'unavailable'
  | 'category_heading';

export type ProductTierId = 'moonpro' | 'moonpro_plus' | 'moonpro_plusplus';

export interface AiVersionInferenceConfig {
  fastTemperature: number;
  fastMaxTokens: number;
  thinkingTemperature: number;
  thinkingMaxTokens: number;
  webSourcesFast: number;
  webSourcesThinking: number;
  preferDeepResearch: boolean;
  validateCodeOutputs: boolean;
}

export interface AiVersionRegistryEntry {
  id: string;
  display_name: string;
  version: string;
  tier: ProductTierId;
  category_heading: 'MOONPRO' | 'MOONPRO+' | 'MOONPRO++';
  is_category_heading: boolean;
  availability: AiVersionAvailability;
  availability_label: string;
  description: string;
  system_prompt_id: 'default_1_0_0' | 'upgraded_1_0_1' | 'none';
  system_prompt_path: string | null;
  inference_config: AiVersionInferenceConfig;
  tool_permissions: string[];
  capabilities: {
    selectable: boolean;
    chat_inference: boolean;
    web_research: boolean;
    mandatory_creative_research: boolean;
    multi_tool_orchestration: boolean;
    output_validation: boolean;
    file_generation: boolean;
    image_generation: boolean;
    video_generation: boolean;
  };
}

export interface PublicAiVersionEntry {
  id: string;
  display_name: string;
  version: string;
  tier: ProductTierId;
  category_heading: 'MOONPRO' | 'MOONPRO+' | 'MOONPRO++';
  is_category_heading: boolean;
  availability: AiVersionAvailability;
  availability_label: string;
  description: string;
  selectable: boolean;
  tool_permissions: string[];
  capabilities: AiVersionRegistryEntry['capabilities'];
  inference_config: AiVersionInferenceConfig;
}

export const DEFAULT_AI_VERSION_ID = 'moonpro-1.0.0';

const BASE_TOOLS_1_0_0 = [
  'web_search',
  'website_reader',
  'calculator',
  'date_calculator',
  'document_processing',
  'ocr',
  'file_generation',
  'python_data_analysis',
  'conversation_search',
];

const EXPANDED_TOOLS_1_0_1 = [
  'web_search',
  'website_reader',
  'calculator',
  'date_calculator',
  'document_processing',
  'ocr',
  'file_generation',
  'code_assistant',
  'python_data_analysis',
  'image_understanding',
  'image_generation',
  'video_generation',
  'speech_recognition',
  'text_to_speech',
  'conversation_search',
];

const BASE_INFERENCE_1_0_0: AiVersionInferenceConfig = {
  fastTemperature: 0.6,
  fastMaxTokens: 1400,
  thinkingTemperature: 0.35,
  thinkingMaxTokens: 3072,
  webSourcesFast: 2,
  webSourcesThinking: 3,
  preferDeepResearch: false,
  validateCodeOutputs: false,
};

const UPGRADED_INFERENCE_1_0_1: AiVersionInferenceConfig = {
  fastTemperature: 0.45,
  fastMaxTokens: 1400,
  thinkingTemperature: 0.3,
  thinkingMaxTokens: 3584,
  webSourcesFast: 2,
  webSourcesThinking: 3,
  preferDeepResearch: true,
  validateCodeOutputs: true,
};

const COMING_SOON_INFERENCE: AiVersionInferenceConfig = {
  fastTemperature: 0.5,
  fastMaxTokens: 2048,
  thinkingTemperature: 0.3,
  thinkingMaxTokens: 4096,
  webSourcesFast: 3,
  webSourcesThinking: 4,
  preferDeepResearch: true,
  validateCodeOutputs: true,
};

function makeLockedMinor(
  ver: string,
  tier: ProductTierId,
  category_heading: 'MOONPRO' | 'MOONPRO+' | 'MOONPRO++',
  availability: 'coming_soon' | 'locked'
): AiVersionRegistryEntry {
  return {
    id: `moonpro-${ver}`,
    display_name: `MoonPro ${ver}`,
    version: ver,
    tier,
    category_heading,
    is_category_heading: false,
    availability,
    availability_label: availability === 'locked' ? 'Coming Soon' : 'Coming Soon',
    description:
      tier === 'moonpro'
        ? 'Upcoming MoonPro release currently in development.'
        : tier === 'moonpro_plus'
          ? 'Planned for the upcoming MoonPro+ edition.'
          : 'Planned for the upcoming MoonPro++ edition.',
    system_prompt_id: 'none',
    system_prompt_path: null,
    inference_config: COMING_SOON_INFERENCE,
    tool_permissions: [],
    capabilities: {
      selectable: false,
      chat_inference: false,
      web_research: false,
      mandatory_creative_research: false,
      multi_tool_orchestration: false,
      output_validation: false,
      file_generation: false,
      image_generation: false,
      video_generation: false,
    },
  };
}

export const AI_VERSION_REGISTRY: AiVersionRegistryEntry[] = [
  // MOONPRO (1–12)
  {
    id: 'heading-moonpro',
    display_name: 'MoonPro',
    version: 'heading',
    tier: 'moonpro',
    category_heading: 'MOONPRO',
    is_category_heading: true,
    availability: 'category_heading',
    availability_label: 'Edition',
    description: 'Core MoonPro Assistant Series',
    system_prompt_id: 'none',
    system_prompt_path: null,
    inference_config: BASE_INFERENCE_1_0_0,
    tool_permissions: [],
    capabilities: {
      selectable: false,
      chat_inference: false,
      web_research: false,
      mandatory_creative_research: false,
      multi_tool_orchestration: false,
      output_validation: false,
      file_generation: false,
      image_generation: false,
      video_generation: false,
    },
  },
  {
    id: 'moonpro-1.0.0',
    display_name: 'MoonPro 1.0.0',
    version: '1.0.0',
    tier: 'moonpro',
    category_heading: 'MOONPRO',
    is_category_heading: false,
    availability: 'available',
    availability_label: 'AVAILABLE',
    description: 'Standard MoonPro assistant with balanced local chat, coding, documents, and web search.',
    system_prompt_id: 'default_1_0_0',
    system_prompt_path: PATHS.promptFile,
    inference_config: BASE_INFERENCE_1_0_0,
    tool_permissions: BASE_TOOLS_1_0_0,
    capabilities: {
      selectable: true,
      chat_inference: true,
      web_research: true,
      mandatory_creative_research: false,
      multi_tool_orchestration: false,
      output_validation: false,
      file_generation: true,
      image_generation: false,
      video_generation: false,
    },
  },
  {
    id: 'moonpro-1.0.1',
    display_name: 'MoonPro 1.0.1',
    version: '1.0.1',
    tier: 'moonpro',
    category_heading: 'MOONPRO',
    is_category_heading: false,
    availability: 'available',
    availability_label: 'AVAILABLE',
    description: 'Upgraded multimodal MoonPro AI with intent analysis, web research, code validation, image generation, and video generation.',
    system_prompt_id: 'upgraded_1_0_1',
    system_prompt_path: `${PATHS.aiDir}/prompt-1.0.1.txt`,
    inference_config: UPGRADED_INFERENCE_1_0_1,
    tool_permissions: EXPANDED_TOOLS_1_0_1,
    capabilities: {
      selectable: true,
      chat_inference: true,
      web_research: true,
      mandatory_creative_research: true,
      multi_tool_orchestration: true,
      output_validation: true,
      file_generation: true,
      image_generation: true,
      video_generation: true,
    },
  },
  makeLockedMinor('1.0.2', 'moonpro', 'MOONPRO', 'coming_soon'),
  makeLockedMinor('1.0.3', 'moonpro', 'MOONPRO', 'coming_soon'),
  makeLockedMinor('1.0.4', 'moonpro', 'MOONPRO', 'coming_soon'),
  makeLockedMinor('1.0.5', 'moonpro', 'MOONPRO', 'coming_soon'),
  makeLockedMinor('1.0.6', 'moonpro', 'MOONPRO', 'coming_soon'),
  makeLockedMinor('1.0.7', 'moonpro', 'MOONPRO', 'coming_soon'),
  makeLockedMinor('1.0.8', 'moonpro', 'MOONPRO', 'coming_soon'),
  makeLockedMinor('1.0.9', 'moonpro', 'MOONPRO', 'coming_soon'),
  makeLockedMinor('1.1.0', 'moonpro', 'MOONPRO', 'coming_soon'),

  // MOONPRO+ (13–23)
  {
    id: 'heading-moonpro-plus',
    display_name: 'MoonPro+',
    version: 'heading',
    tier: 'moonpro_plus',
    category_heading: 'MOONPRO+',
    is_category_heading: true,
    availability: 'category_heading',
    availability_label: 'Coming Soon / Locked',
    description: 'Expanded MoonPro+ Assistant Series',
    system_prompt_id: 'none',
    system_prompt_path: null,
    inference_config: COMING_SOON_INFERENCE,
    tool_permissions: [],
    capabilities: {
      selectable: false,
      chat_inference: false,
      web_research: false,
      mandatory_creative_research: false,
      multi_tool_orchestration: false,
      output_validation: false,
      file_generation: false,
      image_generation: false,
      video_generation: false,
    },
  },
  makeLockedMinor('1.1.1', 'moonpro_plus', 'MOONPRO+', 'locked'),
  makeLockedMinor('1.1.2', 'moonpro_plus', 'MOONPRO+', 'locked'),
  makeLockedMinor('1.1.3', 'moonpro_plus', 'MOONPRO+', 'locked'),
  makeLockedMinor('1.1.4', 'moonpro_plus', 'MOONPRO+', 'locked'),
  makeLockedMinor('1.1.5', 'moonpro_plus', 'MOONPRO+', 'locked'),
  makeLockedMinor('1.1.6', 'moonpro_plus', 'MOONPRO+', 'locked'),
  makeLockedMinor('1.1.7', 'moonpro_plus', 'MOONPRO+', 'locked'),
  makeLockedMinor('1.1.8', 'moonpro_plus', 'MOONPRO+', 'locked'),
  makeLockedMinor('1.1.9', 'moonpro_plus', 'MOONPRO+', 'locked'),
  makeLockedMinor('1.2.0', 'moonpro_plus', 'MOONPRO+', 'locked'),

  // MOONPRO++ (24–34)
  {
    id: 'heading-moonpro-plusplus',
    display_name: 'MoonPro++',
    version: 'heading',
    tier: 'moonpro_plusplus',
    category_heading: 'MOONPRO++',
    is_category_heading: true,
    availability: 'category_heading',
    availability_label: 'Coming Soon / Locked',
    description: 'Next-Gen MoonPro++ Multimodal Series',
    system_prompt_id: 'none',
    system_prompt_path: null,
    inference_config: COMING_SOON_INFERENCE,
    tool_permissions: [],
    capabilities: {
      selectable: false,
      chat_inference: false,
      web_research: false,
      mandatory_creative_research: false,
      multi_tool_orchestration: false,
      output_validation: false,
      file_generation: false,
      image_generation: false,
      video_generation: false,
    },
  },
  makeLockedMinor('1.2.1', 'moonpro_plusplus', 'MOONPRO++', 'locked'),
  makeLockedMinor('1.2.2', 'moonpro_plusplus', 'MOONPRO++', 'locked'),
  makeLockedMinor('1.2.3', 'moonpro_plusplus', 'MOONPRO++', 'locked'),
  makeLockedMinor('1.2.4', 'moonpro_plusplus', 'MOONPRO++', 'locked'),
  makeLockedMinor('1.2.5', 'moonpro_plusplus', 'MOONPRO++', 'locked'),
  makeLockedMinor('1.2.6', 'moonpro_plusplus', 'MOONPRO++', 'locked'),
  makeLockedMinor('1.2.7', 'moonpro_plusplus', 'MOONPRO++', 'locked'),
  makeLockedMinor('1.2.8', 'moonpro_plusplus', 'MOONPRO++', 'locked'),
  makeLockedMinor('1.2.9', 'moonpro_plusplus', 'MOONPRO++', 'locked'),
  makeLockedMinor('1.3.0', 'moonpro_plusplus', 'MOONPRO++', 'locked'),
];

export function getAiVersionEntry(versionOrModelId?: string | null): AiVersionRegistryEntry | undefined {
  if (!versionOrModelId) return undefined;
  const normalized = versionOrModelId.trim().toLowerCase();
  return AI_VERSION_REGISTRY.find(
    (entry) =>
      entry.id.toLowerCase() === normalized ||
      entry.display_name.toLowerCase() === normalized ||
      (!entry.is_category_heading && entry.version.toLowerCase() === normalized)
  );
}

export function looksLikeAiVersionIdentifier(value?: string | null): boolean {
  if (!value) return false;
  const trimmed = value.trim().toLowerCase();
  if (trimmed === 'moonpro' || trimmed === 'moonpro+' || trimmed === 'moonpro++' || trimmed === 'moonpro_plus' || trimmed === 'moonpro_plusplus') {
    return true;
  }
  return /^moonpro[-\s]?\d+\.\d+\.\d+$/i.test(trimmed) || /^heading-moonpro/.test(trimmed);
}

export function validateSelectableAiVersion(requestedId?: string | null): {
  valid: boolean;
  entry: AiVersionRegistryEntry;
  code?: string;
  error?: string;
} {
  if (!requestedId || !requestedId.trim()) {
    const def = AI_VERSION_REGISTRY.find((e) => e.id === DEFAULT_AI_VERSION_ID)!;
    return { valid: true, entry: def };
  }

  const found = getAiVersionEntry(requestedId);
  if (!found) {
    return {
      valid: false,
      entry: AI_VERSION_REGISTRY.find((e) => e.id === DEFAULT_AI_VERSION_ID)!,
      code: 'MODEL_VERSION_UNAVAILABLE',
      error: `Requested AI version "${requestedId}" does not exist in MoonPro's version registry.`,
    };
  }

  if (found.is_category_heading || found.availability !== 'available' || !found.capabilities.selectable) {
    return {
      valid: false,
      entry: found,
      code: found.tier !== 'moonpro' ? 'VERSION_LOCKED' : 'MODEL_VERSION_UNAVAILABLE',
      error: `${found.display_name} is currently unavailable (${found.availability_label}). Only MoonPro 1.0.0 and MoonPro 1.0.1 are active.`,
    };
  }

  return { valid: true, entry: found };
}

export function getRegistryEntryWithPrompt(versionId: string): AiVersionRegistryEntry & { system_prompt: string } {
  const { entry } = validateSelectableAiVersion(versionId);
  const promptState =
    entry.id === 'moonpro-1.0.1' ? getSystemPromptForAiVersion('moonpro-1.0.1') : getSystemPrompt();
  return {
    ...entry,
    system_prompt: promptState.content,
  };
}

export function getPublicAiVersionCatalog(): PublicAiVersionEntry[] {
  return AI_VERSION_REGISTRY.map((e) => ({
    id: e.id,
    display_name: e.display_name,
    version: e.version,
    tier: e.tier,
    category_heading: e.category_heading,
    is_category_heading: e.is_category_heading,
    availability: e.availability,
    availability_label: e.availability_label,
    description: e.description,
    selectable: e.capabilities.selectable,
    tool_permissions: e.tool_permissions,
    capabilities: e.capabilities,
    inference_config: e.inference_config,
  }));
}
