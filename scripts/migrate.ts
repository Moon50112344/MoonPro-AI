import { ensureRuntimeDirectories } from '../backend/config/env.ts';
import { closeDatabase, initDatabase } from '../backend/database/db.ts';
import { loadSystemPrompt } from '../backend/services/promptService.ts';

ensureRuntimeDirectories();
initDatabase();
const prompt = loadSystemPrompt();
console.log(`MoonPro database migrations complete. Prompt hash: ${prompt.versionHash}`);
closeDatabase();
