import { getConfig } from '../../backend/config/env.ts';
import { listModels } from '../../backend/services/modelManager.ts';

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

export function computeLocalLexicalVector(text: string): Record<string, number> {
  const tokens = tokenize(text);
  const tf: Record<string, number> = {};
  for (const t of tokens) {
    tf[t] = (tf[t] || 0) + 1;
  }
  const norm = Math.sqrt(Object.values(tf).reduce((s, v) => s + v * v, 0)) || 1;
  for (const k of Object.keys(tf)) {
    tf[k] = tf[k] / norm;
  }
  return tf;
}

export function cosineSimilaritySparse(a: Record<string, number>, b: Record<string, number>): number {
  let dot = 0;
  for (const [k, val] of Object.entries(a)) {
    if (b[k]) dot += val * b[k];
  }
  return dot;
}

export function cosineSimilarityDense(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom ? dot / denom : 0;
}

export async function generateLocalEmbedding(text: string): Promise<{
  mode: 'ollama-dense' | 'local-lexical';
  vector: number[] | Record<string, number>;
}> {
  const models = await listModels();
  const embedModel = models.find((m) => m.modality === 'embedding' && m.health === 'healthy' && m.provider === 'ollama');
  if (embedModel) {
    try {
      const cfg = getConfig();
      const res = await fetch(`${embedModel.endpointUrl || cfg.ollamaUrl}/api/embeddings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: embedModel.name, prompt: text.slice(0, 4000) }),
      });
      if (res.ok) {
        const data = (await res.json()) as { embedding?: number[] };
        if (Array.isArray(data.embedding) && data.embedding.length > 0) {
          return { mode: 'ollama-dense', vector: data.embedding };
        }
      }
    } catch {
      // Fallback cleanly to deterministic local lexical vector
    }
  }

  return { mode: 'local-lexical', vector: computeLocalLexicalVector(text) };
}

export function scoreTextSimilarity(query: string, candidateText: string, storedEmbeddingJson?: string | null): number {
  const qVec = computeLocalLexicalVector(query);
  if (storedEmbeddingJson) {
    try {
      const parsed = JSON.parse(storedEmbeddingJson) as { mode?: string; vector?: Record<string, number> };
      if (parsed.mode === 'local-lexical' && parsed.vector) {
        const lexical = cosineSimilaritySparse(qVec, parsed.vector);
        if (lexical > 0) return lexical;
      }
    } catch {
      // fallback below
    }
  }
  const cVec = computeLocalLexicalVector(candidateText);
  return cosineSimilaritySparse(qVec, cVec);
}
