import { getCapabilitySnapshot } from '../../backend/services/capabilityService.ts';

export interface VideoGenRequest {
  prompt: string;
  durationSeconds?: number;
  sourceImageFileId?: string;
}

export async function generateVideoLocally(_req: VideoGenRequest): Promise<never> {
  const snapshot = await getCapabilitySnapshot();
  const cap = snapshot.capabilities.find((c) => c.id === 'video_generation');
  throw new Error(
    `VIDEO_GENERATION_UNAVAILABLE (${cap?.status || 'locked'}): ${
      cap?.reason || 'No compatible local video generation model (e.g., Wan) or GPU VRAM is available.'
    }`
  );
}
