import { getCapabilitySnapshot } from '../../backend/services/capabilityService.ts';

export interface ImageGenRequest {
  prompt: string;
  width?: number;
  height?: number;
  steps?: number;
  count?: number;
}

export async function generateImageLocally(_req: ImageGenRequest): Promise<never> {
  const snapshot = await getCapabilitySnapshot();
  const cap = snapshot.capabilities.find((c) => c.id === 'image_generation');
  if (!cap || cap.status !== 'available') {
    throw new Error(
      `IMAGE_GENERATION_UNAVAILABLE (${cap?.status || 'offline'}): ${
        cap?.reason || 'No self-hosted Stable Diffusion or FLUX engine is active.'
      }`
    );
  }
  // If a local SD/FLUX HTTP engine is connected in model-config.json, invoke localhost endpoint here.
  throw new Error('Local diffusion adapter requires an active local SD/FLUX HTTP worker on 127.0.0.1:7860.');
}
