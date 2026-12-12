import fs from 'node:fs';
import path from 'node:path';

/**
 * Node.js Groq Multi-Key Rotator
 * Reads API keys strictly from .env / process.env (never hardcoded in source).
 * Automatically rotates keys on 429 Rate Limit, 401, or transient errors.
 */
export class GroqKeyRotator {
  constructor(baseDir) {
    this.keys = this.loadKeys(baseDir);
    this.currentIndex = 0;
  }

  loadKeys(baseDir) {
    const keys = [];
    const envPath = path.join(baseDir, '.env');
    const envVars = { ...process.env };

    if (fs.existsSync(envPath)) {
      const lines = fs.readFileSync(envPath, 'utf8').split('\n');
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx === -1) continue;
        const k = trimmed.slice(0, eqIdx).trim();
        const v = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
        if (!envVars[k]) envVars[k] = v;
      }
    }

    if (envVars.GROQ_KEYS) {
      for (const k of envVars.GROQ_KEYS.split(',')) {
        if (k.trim()) keys.push(k.trim());
      }
    }
    for (const [k, v] of Object.entries(envVars)) {
      if ((k.startsWith('GROQ_API_KEY') || k.startsWith('GROQ_KEY')) && v && !keys.includes(v.trim())) {
        keys.push(v.trim());
      }
    }
    return keys;
  }

  hasKeys() {
    return this.keys.length > 0;
  }

  async chatCompletion({ messages, model = 'llama-3.3-70b-versatile', temperature = 0.2, maxTokens = 900 }) {
    if (!this.keys.length) {
      throw new Error('No Groq API keys configured in .env');
    }

    let lastError = null;
    const totalAttempts = this.keys.length;

    for (let attempt = 0; attempt < totalAttempts; attempt++) {
      const keyIdx = (this.currentIndex + attempt) % this.keys.length;
      const apiKey = this.keys[keyIdx];

      try {
        const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${apiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            model,
            messages,
            temperature,
            max_tokens: maxTokens
          }),
          signal: AbortSignal.timeout(15000)
        });

        if (res.status === 429 || res.status === 401 || res.status >= 500) {
          const errText = await res.text();
          lastError = new Error(`Groq HTTP ${res.status} on key #${keyIdx + 1}: ${errText.slice(0, 120)}`);
          this.currentIndex = (keyIdx + 1) % this.keys.length;
          continue;
        }

        if (!res.ok) {
          const errText = await res.text();
          throw new Error(`Groq HTTP ${res.status}: ${errText}`);
        }

        const data = await res.json();
        this.currentIndex = keyIdx;
        return {
          content: data.choices?.[0]?.message?.content || '',
          model: data.model || model,
          keyIndexUsed: keyIdx + 1,
          totalKeysInPool: this.keys.length,
          usage: data.usage || null
        };
      } catch (err) {
        lastError = err;
        this.currentIndex = (keyIdx + 1) % this.keys.length;
      }
    }

    throw lastError || new Error('All Groq API keys exhausted');
  }
}
