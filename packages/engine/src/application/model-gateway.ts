import type { MatchCandidate } from "../domain/matching/scoring";
import type { ParticipantProfile } from "../domain/participant";
import type { EmbeddingProvider, LlmProvider } from "./ports";
import { Bulkhead, CircuitBreaker, CircuitOpenError } from "./resilience";

export interface ModelUsage {
  providerId: string;
  operation: "embed" | "rerank";
  attempts: number;
  failures: number;
}

export interface EmbeddingResult {
  embedding: number[] | null;
  providerId: string | null;
}

interface ProviderRuntime {
  circuit: CircuitBreaker;
  bulkhead: Bulkhead;
}

/**
 * Shared infrastructure boundary around model calls. Providers are swappable,
 * failing providers fall back in order, and usage is counted in one place.
 */
export class ModelGateway {
  private readonly runtime = new Map<string, ProviderRuntime>();

  constructor(
    private readonly embeddingProviders: EmbeddingProvider[],
    private readonly llmProviders: LlmProvider[] = [],
    private readonly options: { timeoutMs?: number } = {},
  ) {
    for (const provider of [...embeddingProviders, ...llmProviders]) {
      this.runtime.set(`${provider.constructor.name}:${provider.id}`, {
        circuit: new CircuitBreaker(provider.id),
        bulkhead: new Bulkhead(provider.id),
      });
    }
  }

  get primaryEmbeddingProviderId(): string | null {
    return this.embeddingProviders[0]?.id ?? null;
  }

  async embed(text: string, task: "profile" | "query"): Promise<EmbeddingResult> {
    if (!text.trim() || !this.embeddingProviders.length) return { embedding: null, providerId: null };
    let lastError: unknown = null;
    for (const provider of this.embeddingProviders) {
      try {
        const embedding = await this.call(provider, "embed", () => provider.embed(text, task), this.options.timeoutMs ?? 4_000);
        if (embedding) return { embedding, providerId: provider.id };
      } catch (error) {
        lastError = error;
      }
    }
    if (lastError) console.warn("[model-gateway] embedding providers unavailable", lastError);
    return { embedding: null, providerId: null };
  }

  /** Returns null when every provider is unavailable; callers keep their deterministic scored order. */
  async rerank(viewer: ParticipantProfile, candidates: MatchCandidate[]): Promise<{ candidates: MatchCandidate[]; providerId: string } | null> {
    if (!candidates.length) return { candidates, providerId: "none" };
    for (const provider of this.llmProviders) {
      try {
        const ranked = await this.call(provider, "rerank", () => provider.rerank(viewer, candidates), this.options.timeoutMs ?? 8_000);
        return { candidates: ranked, providerId: provider.id };
      } catch (error) {
        if (!(error instanceof CircuitOpenError)) console.warn(`[model-gateway] rerank provider ${provider.id} failed`, error);
      }
    }
    return null;
  }

  private key(provider: EmbeddingProvider | LlmProvider): string {
    return `${provider.constructor.name}:${provider.id}`;
  }

  private async call<T>(provider: EmbeddingProvider | LlmProvider, operation: "embed" | "rerank", work: () => Promise<T>, timeoutMs: number): Promise<T> {
    const runtime = this.runtime.get(this.key(provider));
    if (!runtime) return work();
    const usage = this.usageFor(provider, operation);
    usage.attempts += 1;
    try {
      return await runtime.circuit.execute(() => runtime.bulkhead.run(() => withTimeout(work(), timeoutMs)));
    } catch (error) {
      usage.failures += 1;
      throw error;
    }
  }

  private readonly usageLog = new Map<string, ModelUsage>();

  private usageFor(provider: EmbeddingProvider | LlmProvider, operation: "embed" | "rerank"): ModelUsage {
    const key = `${operation}:${provider.id}`;
    const existing = this.usageLog.get(key);
    if (existing) return existing;
    const created: ModelUsage = { providerId: provider.id, operation, attempts: 0, failures: 0 };
    this.usageLog.set(key, created);
    return created;
  }

  usageReport(): ModelUsage[] {
    return [...this.usageLog.values()];
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Model call timed out after ${timeoutMs}ms`)), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer!);
  }
}
