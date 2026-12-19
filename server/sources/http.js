'use strict';

const USER_AGENT = 'FootyLive/2.0';

class HttpError extends Error {
    constructor(status, url) {
        super(`HTTP ${status} for ${url}`);
        this.name = 'HttpError';
        this.status = status;
        this.url = url;
    }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function isRetryable(err) {
    if (err instanceof HttpError) return err.status === 429 || err.status >= 500;
    return true; // network errors and timeouts
}

/**
 * fetch() returning parsed JSON, with a timeout and exponential-backoff retries for
 * network errors, 429s and 5xx responses. Other 4xx responses throw an HttpError at once.
 */
async function fetchJson(url, {
    method = 'GET',
    headers = {},
    body,
    timeoutMs = 10_000,
    retries = 2,
    retryDelayMs = 500,
    fetchImpl = globalThis.fetch,
} = {}) {
    for (let attempt = 0; ; attempt++) {
        try {
            const res = await fetchImpl(url, {
                method,
                body,
                headers: { accept: 'application/json', 'user-agent': USER_AGENT, ...headers },
                signal: AbortSignal.timeout(timeoutMs),
            });
            if (!res.ok) throw new HttpError(res.status, url);
            return await res.json();
        } catch (err) {
            if (attempt >= retries || !isRetryable(err)) throw err;
            await sleep(retryDelayMs * 2 ** attempt);
        }
    }
}

module.exports = { fetchJson, HttpError };
