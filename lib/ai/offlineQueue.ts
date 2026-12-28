import NetInfo from '@react-native-community/netinfo';
import {
  createRecipeAdjustment,
  deleteQueuedAiAction,
  getRecipeById,
  listQueuedAiActions,
  markQueuedAiActionAttempt,
} from '@/data/recipes';
import { getAiCredentials } from '@/lib/aiConfig';
import { suggestRecipeAdjustmentsFromCookNote } from '@/lib/ai/cookLogAdjustments';
import type { AiProvider } from '@/lib/secrets';

/** Every failed attempt may have been billed, so retries are spaced out and end. */
const RETRY_DELAY_MS = 15 * 60 * 1000;
const MIN_ATTEMPTS = 5;
const MAX_ATTEMPTS = 20;
const GIVE_UP_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/** A drain can take minutes; a second one would send the same requests again. */
let isDraining = false;
let retryAt = 0;

export async function drainOfflineAiQueue(): Promise<void> {
  if (isDraining) return;
  isDraining = true;
  try {
    const network = await NetInfo.fetch();
    if (!network.isConnected) return;
    // Without a key or with AI off, everything waits without using up attempts.
    const credentials = await getAiCredentials();
    if (!credentials.ok) return;
    await processQueuedActions(credentials);
  } finally {
    isDraining = false;
  }
}

async function processQueuedActions(credentials: {
  provider: AiProvider;
  apiKey: string;
}): Promise<void> {
  for (;;) {
    // Read again each time, so a cook logged during the drain is picked up too.
    // Untried actions come first; one that keeps failing cannot hold them up.
    const [action] = await listQueuedAiActions();
    if (!action || (action.attempts > 0 && Date.now() < retryAt)) return;
    try {
      const { recipeId, cookLogId, note } = JSON.parse(action.payload_json) as {
        recipeId: string;
        cookLogId: string;
        note: string;
      };
      const recipe = await getRecipeById(recipeId);
      if (recipe?.cookLogs.some((log) => log.id === cookLogId)) {
        const suggestions = await suggestRecipeAdjustmentsFromCookNote({
          recipe,
          note,
          provider: credentials.provider,
          apiKey: credentials.apiKey,
        });
        await createRecipeAdjustment({ recipeId, cookLogId, suggestions });
      }
    } catch (error) {
      retryAt = Date.now() + RETRY_DELAY_MS;
      const attempts = action.attempts + 1;
      const age = Date.now() - Date.parse(action.created_at);
      if (attempts >= MAX_ATTEMPTS || (attempts >= MIN_ATTEMPTS && age > GIVE_UP_AFTER_MS)) {
        await deleteQueuedAiAction(action.id);
      } else {
        await markQueuedAiActionAttempt(
          action.id,
          error instanceof Error ? error.message : 'Unknown error'
        );
      }
      return;
    }
    await deleteQueuedAiAction(action.id);
  }
}
