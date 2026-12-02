import { Router } from 'express';
import { fetchAndExtractWebpage, searchPublicWeb } from '../../services/web-research/index.ts';
import { requireAuth } from '../middleware/authMiddleware.ts';
import { getCapabilitySnapshot } from '../services/capabilityService.ts';

const router = Router();
router.use(requireAuth);

router.post('/fetch', async (req, res) => {
  const snapshot = await getCapabilitySnapshot();
  const cap = snapshot.capabilities.find((c) => c.id === 'web_research');
  if (!cap || (cap.status !== 'available' && cap.status !== 'available_with_limitations')) {
    res.status(503).json({ error: cap?.reason || 'Web research disabled.', code: 'SERVICE_OFFLINE' });
    return;
  }

  const { url } = req.body || {};
  if (!url) {
    res.status(400).json({ error: 'Public HTTP/HTTPS URL is required.', code: 'VALIDATION_ERROR' });
    return;
  }

  try {
    const result = await fetchAndExtractWebpage(String(url));
    res.json({ source: result });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Unable to fetch public webpage.',
      code: 'WEB_FETCH_ERROR',
    });
  }
});

router.post('/search', async (req, res) => {
  const snapshot = await getCapabilitySnapshot();
  const cap = snapshot.capabilities.find((c) => c.id === 'web_research');
  if (!cap || (cap.status !== 'available' && cap.status !== 'available_with_limitations')) {
    res.status(503).json({ error: cap?.reason || 'Web research disabled.', code: 'SERVICE_OFFLINE' });
    return;
  }

  const { query } = req.body || {};
  if (!query || !String(query).trim()) {
    res.status(400).json({ error: 'Search query is required.', code: 'VALIDATION_ERROR' });
    return;
  }

  try {
    const results = await searchPublicWeb(String(query));
    res.json({ query: String(query), results, retrievedAt: new Date().toISOString() });
  } catch (err) {
    res.status(503).json({
      error: err instanceof Error ? err.message : 'Web search failed or offline.',
      code: 'WEB_SEARCH_ERROR',
    });
  }
});

export default router;
