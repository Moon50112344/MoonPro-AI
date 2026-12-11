export type CapabilityStatus =
  | 'available'
  | 'available_with_limitations'
  | 'model_not_installed'
  | 'hardware_insufficient'
  | 'service_offline'
  | 'locked'
  | 'coming_soon'
  | 'disabled_by_admin';

export interface UserProfile {
  id: string;
  email: string;
  username: string;
  displayName: string;
  role: 'user' | 'admin';
}

export interface VersionEntitlement {
  versionId: 'moonpro' | 'moonpro_plus' | 'moonpro_plusplus';
  displayName: string;
  badgeLabel: string;
  status: 'available' | 'locked' | 'coming_soon' | 'disabled_by_admin';
  description: string;
  capabilities: string[];
}

export interface CapabilityEntry {
  id: string;
  name: string;
  category: string;
  requiredVersion: 'moonpro' | 'moonpro_plus' | 'moonpro_plusplus';
  status: CapabilityStatus;
  reason: string;
  remediation?: string;
}

export interface LocalModelRecord {
  id: string;
  name: string;
  publicName?: string;
  publicSubtitle?: string;
  publicStatus?: 'available' | 'initializing' | 'unavailable';
  provider: string;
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

export interface ToolProgressEvent {
  toolId: string;
  toolName: string;
  status: 'running' | 'completed' | 'failed' | 'unavailable';
  label: string;
  detail?: string;
}

export interface ToolStatusEntry {
  id: string;
  name: string;
  displayName: string;
  description?: string;
  userDescription?: string;
  adminDescription?: string;
  runtimeStatus:
    | 'available'
    | 'not_installed'
    | 'installing'
    | 'initializing'
    | 'unavailable'
    | 'hardware_insufficient'
    | 'failed'
    | 'disabled';
  installStatus: 'installed' | 'not_installed' | 'installing' | 'failed';
  status?: string;
  reason?: string;
  permission: 'user' | 'admin';
  canAdminInstall: boolean;
  installationSource?: string;
  errorMessage?: string | null;
  lastHealthCheck?: string;
  progressPercent?: number;
}

export interface HardwareProfile {
  platform: string;
  arch: string;
  hostname: string;
  cpuModel: string;
  cpuCores: number;
  totalRamMb: number;
  freeRamMb: number;
  usedRamPercent: number;
  diskAvailableMb: number | null;
  gpu: {
    available: boolean;
    vendor: string | null;
    name: string | null;
    vramMb: number | null;
    details: string;
  };
  binaries: Record<string, boolean>;
  pythonPackages?: Record<string, boolean>;
  detectedAt: string;
}

export type BootstrapStage =
  | 'idle'
  | 'checking_local_models'
  | 'preparing_installation'
  | 'downloading_model'
  | 'verifying_model'
  | 'initializing_engine'
  | 'testing_model'
  | 'ready'
  | 'hardware_insufficient'
  | 'download_failed'
  | 'inference_test_failed'
  | 'engine_offline';

export interface BootstrapStatusSnapshot {
  stage: BootstrapStage;
  stageLabel: string;
  progressPercent: number;
  downloadedBytes: number;
  totalBytes: number;
  activeModelId: string | null;
  activeModelName: string | null;
  modelPath: string | null;
  usingDefaultUrl: boolean;
  customModelUrl: string;
  defaultModelRepository: string;
  defaultModelUrl: string;
  engineOnline: boolean;
  engineEndpointConfigured: boolean;
  errorMessage: string | null;
  remediation: string | null;
  lastTestedAt: string | null;
  updatedAt: string;
}

export type AiVersionAvailability =
  | 'available'
  | 'coming_soon'
  | 'locked'
  | 'unavailable'
  | 'category_heading';

export interface AiVersionEntry {
  id: string;
  display_name: string;
  version: string;
  tier: 'moonpro' | 'moonpro_plus' | 'moonpro_plusplus';
  category_heading: 'MOONPRO' | 'MOONPRO+' | 'MOONPRO++';
  is_category_heading: boolean;
  availability: AiVersionAvailability;
  availability_label: string;
  description: string;
  selectable: boolean;
  tool_permissions: string[];
  capabilities: {
    selectable: boolean;
    chat_inference: boolean;
    web_research: boolean;
    mandatory_creative_research: boolean;
    multi_tool_orchestration: boolean;
    output_validation: boolean;
    file_generation: boolean;
    image_generation?: boolean;
    video_generation?: boolean;
  };
}

export interface CapabilitySnapshot {
  versions: VersionEntitlement[];
  aiVersions?: AiVersionEntry[];
  capabilities: CapabilityEntry[];
  hardware: HardwareProfile;
  models: LocalModelRecord[];
  modelBootstrap?: BootstrapStatusSnapshot;
  activeTextModelCount: number;
  activeVisionModelCount: number;
}

export type AiMode = 'fast' | 'thinking';

export interface WebSourceCitation {
  title: string;
  url: string;
  domain: string;
  snippet?: string;
  accessStatus?: string;
  statusNote?: string;
}

export interface ConversationSummary {
  id: string;
  title: string;
  projectId: string | null;
  assistantId: string | null;
  versionTier: string;
  modelId: string | null;
  aiVersion?: string | null;
  aiMode?: AiMode | null;
  isPinned: boolean;
  isArchived: boolean;
  messageCount?: number;
  lastMessagePreview?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  attachments: string[];
  metadata: Record<string, unknown>;
  feedback: 'up' | 'down' | null;
  createdAt: string;
  updatedAt?: string;
}

export interface UploadedFileRecord {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  metadata: Record<string, unknown>;
  projectId: string | null;
  conversationId: string | null;
  preview: string;
  createdAt: string;
}

export interface ProjectRecord {
  id: string;
  name: string;
  description: string;
  instructions: string;
  fileCount: number;
  conversationCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface MemoryRecord {
  id: string;
  projectId: string | null;
  category: string;
  content: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  score?: number;
}

export interface CustomAssistantRecord {
  id: string;
  name: string;
  description: string;
  instructions: string;
  modelId: string | null;
  isEnabled: boolean;
  tools: string[];
  createdAt?: string;
  updatedAt?: string;
}

export interface WorkspaceFileRecord {
  id: string;
  name: string;
  language: string;
  mode: 'code' | 'document';
  content: string;
  versionHistory: Array<{ savedAt: string; content: string }>;
  projectId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UserSettings {
  theme: 'dark' | 'light';
  language: string;
  preferredModelId: string | null;
  aiVersion?: string;
  aiMode?: AiMode;
  memoryEnabled: boolean;
  memoryPrivacyMode: string;
  voiceInputEnabled: boolean;
  voiceTtsEnabled: boolean;
  preferredVoice: string;
  conversationPrivacy: string;
}

export interface GeneratedAssetRecord {
  id: string;
  assetType?: 'file' | 'image' | 'video' | 'audio';
  fileName: string;
  format: string;
  mimeType: string;
  sizeBytes: number;
  downloadUrl: string;
  previewUrl?: string;
  metadata?: Record<string, unknown>;
  createdAt?: string;
  status?: 'generated';
}

export interface ActiveMediaJobInfo {
  id: string;
  jobType: 'image_generation' | 'video_generation';
  status: string;
  progress: number;
  prompt: string;
  durationSeconds?: number;
  result?: {
    assets?: GeneratedAssetRecord[];
    asset?: GeneratedAssetRecord;
  } | null;
  errorMessage?: string | null;
}

export interface GeneratedFilePreview {
  id: string;
  fileName: string;
  format: string;
  mimeType: string;
  sizeBytes: number;
  previewKind: 'text' | 'table' | 'archive' | 'pdf' | 'binary';
  textContent?: string;
  sheetPreview?: { sheetName: string; rows: Array<Record<string, unknown>> };
  archiveEntries?: Array<{ path: string; compressedSize: number; uncompressedSize: number; isDir: boolean }>;
  createdAt: string;
}

export interface ApiKeyRecord {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  status: 'active' | 'revoked' | 'deleted';
  lastUsedAt: string | null;
  revokedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
}

export interface ApiKeyQuota {
  used: number;
  max: number;
  remaining: number;
}

export interface MediaEnvironmentDiagnostics {
  osPlatform: string;
  osArch: string;
  osDistro: string;
  currentUser: string;
  effectiveUid: number | null;
  isRoot: boolean;
  aptAvailable: boolean;
  hasInstallPrivileges: boolean;
  writablePaths: string[];
  diskAvailableMb: number | null;
  freeRamMb: number;
  pythonAvailable: boolean;
  pythonVersion: string | null;
  pythonVenvSupported: boolean;
  pythonEnsurepipAvailable: boolean;
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
  venvReady: boolean;
  modelReady: boolean;
  missingDependency: string[];
  attemptedMethod: string | null;
  rawError: string | null;
}

export interface MediaDependencyStatus {
  id: 'moonpro_media_engine';
  stage: string;
  ready: boolean;
  progressPercent: number;
  message: string;
  errorMessage: string | null;
  modelRepo: string;
  modelDir: string;
  venvPython: string;
  diagnostics: MediaEnvironmentDiagnostics | null;
  updatedAt: string;
}
