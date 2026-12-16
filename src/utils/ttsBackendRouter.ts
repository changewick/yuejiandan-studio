import type {
  ActiveRouteMode,
  BackendSlotId,
  ReaderSettings,
} from '../types/reader';
import {
  createAbortError,
  isAbortError,
  MissingEngineConfigError,
  RateLimitError,
  synthesizeGeminiDirect,
  synthesizeViaBackendNode,
} from './ttsClient';

export type ResolvedRouteId = BackendSlotId | 'gemini';

export interface RouteCandidate {
  id: ResolvedRouteId;
  label: string;
}

export interface RoutedSynthesisResult {
  blob: Blob;
  usedRoute: ResolvedRouteId;
  usedLabel: string;
  failedOverFrom: string | null;
}

const NODE_COOLDOWN_MS = 45_000;
const GEMINI_RATE_LIMIT_COOLDOWN_MS = 65_000;

const routeCooldownUntil = new Map<ResolvedRouteId, number>();

export function resetRouteCooldowns(target?: ResolvedRouteId): void {
  if (target) {
    routeCooldownUntil.delete(target);
  } else {
    routeCooldownUntil.clear();
  }
}

export function isRouteCoolingDown(id: ResolvedRouteId, now = Date.now()): boolean {
  const until = routeCooldownUntil.get(id);
  if (!until) return false;
  if (now >= until) {
    routeCooldownUntil.delete(id);
    return false;
  }
  return true;
}

function isCandidateConfigured(id: ResolvedRouteId, settings: ReaderSettings): boolean {
  if (id === 'gemini') {
    return settings.geminiDirect.apiKey.trim().length > 0;
  }
  return settings.backends[id].endpointUrl.trim().length > 0;
}

function getCandidateLabel(id: ResolvedRouteId, settings: ReaderSettings): string {
  if (id === 'gemini') {
    return 'Gemini 本地直连';
  }
  return settings.backends[id].name.trim() || id.toUpperCase();
}

/**
 * Computes the ordered list of configured TTS backend candidates for a request.
 * Supports:
 * - 'auto': PC 1 -> PC 2 -> 24h Cloud -> Gemini Direct
 * - Specific node ('pc1' | 'pc2' | 'cloud' | 'gemini'): tries selected node first,
 *   then seamlessly falls over to remaining configured nodes if `settings.autoFailover` is enabled.
 */
export function buildOrderedCandidates(settings: ReaderSettings): RouteCandidate[] {
  const orderMap: Record<ActiveRouteMode, ResolvedRouteId[]> = {
    auto: ['pc1', 'pc2', 'cloud', 'gemini'],
    pc1: settings.autoFailover ? ['pc1', 'pc2', 'cloud', 'gemini'] : ['pc1'],
    pc2: settings.autoFailover ? ['pc2', 'pc1', 'cloud', 'gemini'] : ['pc2'],
    cloud: settings.autoFailover ? ['cloud', 'pc1', 'pc2', 'gemini'] : ['cloud'],
    gemini: settings.autoFailover ? ['gemini', 'pc1', 'pc2', 'cloud'] : ['gemini'],
  };

  const rawOrder = orderMap[settings.activeRoute] ?? orderMap.auto;
  const configured = rawOrder.filter((id) => isCandidateConfigured(id, settings));

  if (configured.length <= 1) {
    return configured.map((id) => ({id, label: getCandidateLabel(id, settings)}));
  }

  const now = Date.now();
  const healthy: RouteCandidate[] = [];
  const cooling: RouteCandidate[] = [];

  for (const id of configured) {
    const item = {id, label: getCandidateLabel(id, settings)};
    if (isRouteCoolingDown(id, now)) {
      cooling.push(item);
    } else {
      healthy.push(item);
    }
  }

  // Always try healthy nodes first; keep cooling nodes at the tail as last-resort retry
  return [...healthy, ...cooling];
}

export function hasAnyConfiguredRoute(settings: ReaderSettings): boolean {
  return (
    settings.backends.pc1.endpointUrl.trim().length > 0 ||
    settings.backends.pc2.endpointUrl.trim().length > 0 ||
    settings.backends.cloud.endpointUrl.trim().length > 0 ||
    settings.geminiDirect.apiKey.trim().length > 0
  );
}

/**
 * Synthesizes paragraph audio through the multi-node pool with automatic sub-3s failover
 * so powering off PC 1 or hitting a rate limit seamlessly relays to PC 2 or 24h Cloud without stopping reading.
 */
export async function synthesizeWithFailover(params: {
  text: string;
  voiceId: string;
  pitchOffset: number;
  scriptMode: boolean;
  settings: ReaderSettings;
  signal?: AbortSignal;
}): Promise<RoutedSynthesisResult> {
  if (params.signal?.aborted) {
    throw createAbortError();
  }

  const candidates = buildOrderedCandidates(params.settings);
  if (candidates.length === 0) {
    throw new MissingEngineConfigError();
  }

  let firstFailedLabel: string | null = null;
  let lastError: unknown = null;

  for (let i = 0; i < candidates.length; i += 1) {
    if (params.signal?.aborted) {
      throw createAbortError();
    }

    const candidate = candidates[i];
    const hasBackupAfterThis = i + 1 < candidates.length;

    try {
      let blob: Blob;
      if (candidate.id === 'gemini') {
        blob = await synthesizeGeminiDirect({
          text: params.text,
          voiceId: params.voiceId,
          pitchOffset: params.pitchOffset,
          scriptMode: params.scriptMode,
          geminiDirect: params.settings.geminiDirect,
          signal: params.signal,
        });
      } else {
        const node = params.settings.backends[candidate.id];
        // Use fast 3.2s timeout when backup nodes exist so an offline PC fails over almost invisibly
        const timeoutMs =
          node.id === 'cloud'
            ? 9000
            : hasBackupAfterThis
              ? 3200
              : 6000;

        blob = await synthesizeViaBackendNode({
          node,
          text: params.text,
          voiceId: params.voiceId,
          pitchOffset: params.pitchOffset,
          scriptMode: params.scriptMode,
          timeoutMs,
          signal: params.signal,
        });
      }

      // Candidate succeeded -> clear any prior cooldown on it
      routeCooldownUntil.delete(candidate.id);

      return {
        blob,
        usedRoute: candidate.id,
        usedLabel: candidate.label,
        failedOverFrom: firstFailedLabel,
      };
    } catch (err) {
      if (params.signal?.aborted || isAbortError(err)) {
        throw createAbortError();
      }

      lastError = err;
      if (!firstFailedLabel) {
        firstFailedLabel = candidate.label;
      }

      const cooldownDuration =
        err instanceof RateLimitError ? GEMINI_RATE_LIMIT_COOLDOWN_MS : NODE_COOLDOWN_MS;
      routeCooldownUntil.set(candidate.id, Date.now() + cooldownDuration);

      if (!hasBackupAfterThis) {
        break;
      }
    }
  }

  if (lastError instanceof Error) {
    throw lastError;
  }
  throw new Error('所有已配置的语音节点暂时无法连接，请检查网络或开启 24h 云端后端');
}
