import { AIProviderError, type AIProvider } from './types';
import { OpenAICompatibleProvider } from './providers/openai-compatible';

export function createAIProvider(source: NodeJS.ProcessEnv = process.env): AIProvider {
  const { AI_PROVIDER, AI_BASE_URL, AI_API_KEY, AI_MODEL } = source;
  if (AI_PROVIDER !== 'openai-compatible' || !AI_BASE_URL || !AI_API_KEY || !AI_MODEL) {
    throw new AIProviderError('configuration');
  }
  return new OpenAICompatibleProvider({ baseUrl: AI_BASE_URL, apiKey: AI_API_KEY, model: AI_MODEL });
}
