// Pure profile merging logic: identity-preserving subscription refresh + manual imports/dedupe.
import crypto from 'node:crypto';
import { MAX_UPDATE_INTERVAL_MIN, type ServerProfile, type Subscription } from '../../shared/types';
import { profileLinkKey, type ParsedProfile } from './links';

export function serverIdForSubscription(subscriptionId: string, linkKey: string): string {
  return 's' + crypto.createHash('sha1').update(`${subscriptionId}|${linkKey}`).digest('hex').slice(0, 12);
}

export function serverIdForManual(linkKey: string): string {
  return 'm' + crypto.createHash('sha1').update(`manual|${linkKey}`).digest('hex').slice(0, 12);
}

/**
 * Replace a subscription's profiles while preserving everything the user owns:
 * id, pinned, hidden, lastUsedAt, lastDelayMs, lastProbeAt survive a refresh by linkKey.
 */
export function mergeSubscriptionProfiles(existing: ServerProfile[], subscriptionId: string, parsed: ParsedProfile[]): { servers: ServerProfile[]; added: number; removed: number; skipped: number } {
  const oldForSub = existing.filter((s) => s.subscriptionId === subscriptionId);
  const others = existing.filter((s) => s.subscriptionId !== subscriptionId);
  const byKey = new Map(oldForSub.map((s) => [profileLinkKey(s), s]));
  const used = new Set<string>();
  const seenKeys = new Set<string>();
  const next: ServerProfile[] = [];
  let added = 0;
  let skipped = 0;
  parsed.forEach((p, index) => {
    // Duplicate link inside the same response: skip it for new and existing profiles alike
    // (otherwise two new duplicates would get the same deterministic id).
    if (seenKeys.has(p.linkKey)) {
      skipped++;
      return;
    }
    seenKeys.add(p.linkKey);
    const prev = byKey.get(p.linkKey);
    if (prev) {
      used.add(prev.id);
      next.push({
        ...prev,
        name: p.name || prev.name,
        type: p.type,
        server: p.server,
        port: p.port,
        outbound: p.outbound,
        group: p.group ?? null,
        order: index,
        hidden: prev.hidden,
      });
    } else {
      added++;
      next.push({
        id: serverIdForSubscription(subscriptionId, p.linkKey),
        subscriptionId,
        name: p.name,
        type: p.type,
        server: p.server,
        port: p.port,
        outbound: p.outbound,
        group: p.group ?? null,
        pinned: false,
        hidden: false,
        order: index,
        lastUsedAt: null,
        lastDelayMs: null,
        lastProbeAt: null,
        countryCode: null,
      });
    }
  });
  const removed = oldForSub.length - used.size;
  return { servers: [...others, ...next], added, removed, skipped };
}

/** Append manual profiles, skipping ones whose connection already exists in the manual pool. */
export function appendManualProfiles(existing: ServerProfile[], parsed: ParsedProfile[]): { servers: ServerProfile[]; added: number; skipped: number } {
  const known = new Set(existing.filter((s) => s.subscriptionId == null).map((s) => profileLinkKey(s)));
  const next = [...existing];
  let added = 0;
  let skipped = 0;
  let order = next.filter((s) => s.subscriptionId == null).reduce((m, s) => Math.max(m, s.order + 1), 0);
  for (const p of parsed) {
    if (known.has(p.linkKey)) {
      skipped++;
      continue;
    }
    known.add(p.linkKey);
    next.push({
      id: serverIdForManual(p.linkKey),
      subscriptionId: null,
      name: p.name,
      type: p.type,
      server: p.server,
      port: p.port,
      outbound: p.outbound,
      group: p.group ?? null,
      pinned: false,
      hidden: false,
      order: order++,
      lastUsedAt: null,
      lastDelayMs: null,
      lastProbeAt: null,
      countryCode: null,
    });
    added++;
  }
  return { servers: next, added, skipped };
}

export function newSubscriptionRecord(input: { url: string; name?: string; userAgentPreset?: Subscription['userAgentPreset']; customUserAgent?: string | null; sendHwid?: boolean; allowInsecureHttp?: boolean; autoUpdate?: boolean; updateIntervalMin?: number }): Subscription {
  return {
    id: 'sub' + crypto.randomBytes(5).toString('hex'),
    name: input.name?.trim() || 'Подписка',
    url: input.url,
    userAgentPreset: input.userAgentPreset ?? 'detent',
    customUserAgent: input.customUserAgent ?? null,
    sendHwid: input.sendHwid !== false,
    allowInsecureHttp: !!input.allowInsecureHttp,
    autoUpdate: input.autoUpdate !== false,
    updateIntervalMin: Math.max(1, Math.min(MAX_UPDATE_INTERVAL_MIN, Math.round(input.updateIntervalMin ?? 24 * 60))),
    lastUpdatedAt: null,
    lastError: null,
    expireAt: null,
    totalBytes: null,
    usedBytes: null,
    routing: null,
  };
}
