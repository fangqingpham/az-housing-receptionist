'use strict';

const { config } = require('./config');

/**
 * Modular realtime-provider selection.
 *
 * Both OpenAI (direct) and Azure OpenAI expose the SAME GA realtime protocol
 * (events, session.update shape, audio formats). Only the connection differs:
 *   - OpenAI: wss://api.openai.com/v1/realtime?model=<model>, Bearer auth.
 *   - Azure : wss://<resource>/openai/v1/realtime?model=<deployment>, api-key auth.
 *
 * So everything downstream (src/realtimeSession.js) is provider-agnostic and
 * only needs { url, headers, model } from here.
 *
 * Add a new provider by adding a branch that returns { provider, model, url, headers }.
 */
function buildConnection() {
  switch (config.provider) {
    case 'openai': {
      if (!config.openai.apiKey) {
        throw new Error('OPENAI_API_KEY is required when PROVIDER=openai.');
      }
      const model = config.openai.model;
      const headers = { Authorization: `Bearer ${config.openai.apiKey}` };
      // Optional safety identifier (a stable, non-PII hash) for abuse monitoring.
      if (config.openai.safetyIdentifier) {
        headers['OpenAI-Safety-Identifier'] = config.openai.safetyIdentifier;
      }
      return {
        provider: 'openai',
        model,
        url: `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(model)}`,
        headers,
      };
    }

    case 'azure': {
      if (!config.azure.endpoint || !config.azure.apiKey || !config.azure.deployment) {
        throw new Error(
          'PROVIDER=azure requires AZURE_OPENAI_ENDPOINT, AZURE_OPENAI_API_KEY, and AZURE_OPENAI_DEPLOYMENT_NAME.'
        );
      }
      const host = config.azure.endpoint
        .trim()
        .replace(/^https?:\/\//i, '')
        .replace(/\/+$/, '');
      const model = config.azure.deployment;
      return {
        provider: 'azure',
        model,
        // GA path uses /openai/v1/realtime with model= (the deployment name).
        url: `wss://${host}/openai/v1/realtime?model=${encodeURIComponent(model)}`,
        headers: { 'api-key': config.azure.apiKey },
      };
    }

    default:
      throw new Error(`Unknown PROVIDER "${config.provider}". Use "openai" or "azure".`);
  }
}

module.exports = { buildConnection };
