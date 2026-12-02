import fs from 'node:fs';
import { getConfig } from '../../backend/config/env.ts';
import { listModels } from '../../backend/services/modelManager.ts';

export async function analyzeImageLocally(options: {
  imagePath: string;
  prompt: string;
  modelId?: string;
}): Promise<{ analysis: string; modelId: string }> {
  const models = await listModels();
  const visionModels = models.filter((m) => m.modality === 'vision' && m.health === 'healthy');

  if (visionModels.length === 0) {
    throw new Error(
      'MODEL_NOT_INSTALLED: No local vision-language model (e.g., LLaVA or Qwen2-VL) is currently online.'
    );
  }

  const chosen = (options.modelId && visionModels.find((m) => m.id === options.modelId)) || visionModels[0];
  const cfg = getConfig();
  const base64Image = fs.readFileSync(options.imagePath).toString('base64');

  if (chosen.provider === 'ollama') {
    const res = await fetch(`${chosen.endpointUrl || cfg.ollamaUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: chosen.name,
        stream: false,
        messages: [
          {
            role: 'user',
            content: options.prompt || 'Describe this image accurately, including any visible text.',
            images: [base64Image],
          },
        ],
      }),
    });
    if (!res.ok) {
      throw new Error(`Local vision model returned status ${res.status}.`);
    }
    const data = (await res.json()) as { message?: { content?: string } };
    return {
      analysis: data.message?.content || '',
      modelId: chosen.id,
    };
  }

  const res = await fetch(`${chosen.endpointUrl || cfg.llamacppUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: chosen.name,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: options.prompt || 'Describe this image accurately.' },
            { type: 'image_url', image_url: { url: `data:image/png;base64,${base64Image}` } },
          ],
        },
      ],
    }),
  });
  if (!res.ok) {
    throw new Error(`Local vision server returned status ${res.status}.`);
  }
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  return {
    analysis: data.choices?.[0]?.message?.content || '',
    modelId: chosen.id,
  };
}
