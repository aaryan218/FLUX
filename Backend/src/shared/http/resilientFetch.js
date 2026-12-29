'use strict';

/**
 * Outbound HTTP fetch wrapper with AbortController timeout and
 * exponential backoff retries with random jitter.
 */
async function resilientFetch(url, options = {}, { timeoutMs = 5000, retries = 2, baseDelayMs = 150 } = {}) {
  let lastError;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal,
      });
      clearTimeout(timer);

      // Retry only on transient 5xx / 429 responses
      if ((response.status >= 500 || response.status === 429) && attempt < retries) {
        const delay = baseDelayMs * Math.pow(2, attempt) + Math.floor(Math.random() * 100);
        await new Promise((r) => setTimeout(r, delay));
        continue;
      }

      return response;
    } catch (err) {
      clearTimeout(timer);
      lastError = err;
      if (attempt < retries) {
        const delay = baseDelayMs * Math.pow(2, attempt) + Math.floor(Math.random() * 100);
        await new Promise((r) => setTimeout(r, delay));
        continue;
      }
    }
  }

  throw lastError;
}

module.exports = {
  resilientFetch,
};
