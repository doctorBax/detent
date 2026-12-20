// sing-box config builder — validated against v1.14.9 (`sing-box check` / `schema` in research/singbox).
// One compiler feeds both the running core and the "Active rules" screen, so what the UI says is
// literally what the core is doing (same order, same matchers, same targets).
//
// Routing pipeline (Happ/Incy-style):
//   private/local → per-app → custom domain rules → ads → RU domains → resolve → custom IP rules
//   → RU IPs → final; DNS is split so direct domains resolve locally and proxied ones resolve DoH
//   through the tunnel.
import {
  DEFAULT_RULE_TOGGLES,
  cleanMatcherValue,
  normalizeAppRules,
  normalizeCustomRules,
  normalizeRuleToggles,
  type AppRule,
  type AppSettings,
  type CustomRouteRule,
  type RouteTarget,
  type RuleToggleKey,
  type RuleToggles,
  type RuleView,
  type RulesView,
  type RoutingMode,
  type ServerProfile,
  type SubRouteRule,
  type Subscription,
} from '../../shared/types';

export const PROXY_TAG = 'proxy';
export const DIRECT_TAG = 'direct';

const RULE_SET_BASE = {
  geosite: 'https://cdn.jsdelivr.net/gh/SagerNet/sing-geosite@rule-set/',
  geoip: 'https://cdn.jsdelivr.net/gh/SagerNet/sing-geoip@rule-set/',
} as const;

export const RULE_SET_URLS = {
  ruDomains: `${RULE_SET_BASE.geosite}geosite-category-ru.srs`,
  ruIp: `${RULE_SET_BASE.geoip}geoip-ru.srs`,
  ads: `${RULE_SET_BASE.geosite}geosite-category-ads-all.srs`,
} as const;

export const PROBE_URL_PRIMARY = 'https://www.gstatic.com/generate_204';

/** Stable, URL-safe outbound tag for a server id. */
export function serverTag(serverId: string): string {
  return `s-${serverId.replace(/[^A-Za-z0-9_-]/g, '_')}`;
}

export function isEndpointOutbound(o: Record<string, unknown>): boolean {
  return o.type === 'wireguard';
}

export interface BuildOptions {
  servers: ServerProfile[];
  settings: Pick<AppSettings, 'routingMode' | 'connectionMode'> & {
    rulesConfig?: Partial<RuleToggles> | null;
    appRules?: AppRule[] | null;
    customRules?: CustomRouteRule[] | null;
  };
  mode: 'tunnel' | 'probe';
  /** mixed inbound listen port (tunnel + system-proxy mode). */
  proxyPort: number;
  clashPort: number;
  clashSecret: string;
  /** cache_file path (rule-set cache). */
  cachePath: string | null;
  logLevel?: 'debug' | 'info' | 'warn' | 'error';
  defaultServerId: string | null;
  /** When false, remote rule-sets are omitted (fallback if downloads fail at startup). */
  includeRuleSets?: boolean;
  /** Subscriptions (for the "subscription" routing mode, which uses the selected server's subscription rules). */
  subscriptions?: Subscription[] | null;
  /** Reject IPv6 traffic in the tunnel (used on Android where the tun advertises IPv6 but the server may be IPv4-only). */
  blockIpv6?: boolean;
  /** Match app rules by process_name (desktop) or package_name (Android). */
  appRuleKind?: 'process' | 'package';
}

export interface BuiltConfig {
  config: Record<string, unknown>;
  tagByServerId: Record<string, string>;
  serverIdByTag: Record<string, string>;
  ruleViews: RulesView;
  endpointServerIds: string[];
}

const MODE_LABEL_RU: Record<RoutingMode, string> = {
  smart: 'Умный',
  all: 'Весь трафик',
  rules: 'По правилам',
  subscription: 'Из подписки',
};

const KIND_TITLES_RU: Record<string, string> = {
  domain: 'Домен',
  'domain-suffix': 'Домен и поддомены',
  'domain-keyword': 'Домен содержит',
  'ip-cidr': 'IP-адрес или подсеть',
  port: 'Порт',
  geoip: 'Страна IP',
  geosite: 'Категория GeoSite',
  'process-name': 'Приложение',
};

const LOCAL_DOMAIN_SUFFIXES = ['local', 'lan', 'localhost', 'home.arpa'];

interface RuleSetDef {
  tag: string;
  url: string;
}

interface Matcher {
  sb: Record<string, unknown>;
  requiresRuleSet: boolean;
  /** True when the matcher targets the destination IP and needs a prior `resolve` action for domains. */
  needsResolve: boolean;
}

/** Build a sing-box rule matcher for a portable/custom rule kind. Returns null for unusable input. */
function buildMatcher(
  kind: string,
  rawValue: string,
  prefix: 'custom' | 'sub',
  ruleSets: RuleSetDef[],
  includeRuleSets: boolean,
): Matcher | null {
  if (kind === 'final') return null;
  const value = cleanMatcherValue(kind, rawValue);
  if (!value) return null;
  switch (kind) {
    case 'domain':
      return { sb: { domain: [value] }, requiresRuleSet: false, needsResolve: false };
    case 'domain-suffix':
      return { sb: { domain_suffix: [value] }, requiresRuleSet: false, needsResolve: false };
    case 'domain-keyword':
      return { sb: { domain_keyword: [value] }, requiresRuleSet: false, needsResolve: false };
    case 'ip-cidr':
      return { sb: { ip_cidr: [value] }, requiresRuleSet: false, needsResolve: true };
    case 'port': {
      const dash = value.indexOf('-');
      if (dash > 0) {
        return { sb: { port_range: [`${value.slice(0, dash)}:${value.slice(dash + 1)}`] }, requiresRuleSet: false, needsResolve: false };
      }
      return { sb: { port: [Number(value)] }, requiresRuleSet: false, needsResolve: false };
    }
    case 'process-name':
      return { sb: { process_name: [value] }, requiresRuleSet: false, needsResolve: false };
    case 'geoip': {
      const code = value.toLowerCase();
      const tag = `${prefix}-geoip-${code}`;
      if (includeRuleSets && !ruleSets.some((r) => r.tag === tag)) {
        ruleSets.push({ tag, url: `${RULE_SET_BASE.geoip}geoip-${code}.srs` });
      }
      return { sb: { rule_set: [tag] }, requiresRuleSet: true, needsResolve: true };
    }
    case 'geosite': {
      const tag = `${prefix}-geosite-${value}`;
      if (includeRuleSets && !ruleSets.some((r) => r.tag === tag)) {
        ruleSets.push({ tag, url: `${RULE_SET_BASE.geosite}geosite-${value}.srs` });
      }
      return { sb: { rule_set: [tag] }, requiresRuleSet: true, needsResolve: false };
    }
    default:
      return null;
  }
}

function actionRule(matcher: Record<string, unknown>, target: RouteTarget): Record<string, unknown> {
  return target === 'block'
    ? { ...matcher, action: 'reject', method: 'default' }
    : { ...matcher, action: 'route', outbound: target === 'direct' ? DIRECT_TAG : PROXY_TAG };
}

interface CompileOptions {
  includeRuleSets?: boolean;
  includeDisabled?: boolean;
  appRules?: AppRule[] | null;
  appRuleKind?: 'process' | 'package';
  customRules?: CustomRouteRule[] | null;
  subscriptionRules?: SubRouteRule[] | null;
  blockIpv6?: boolean;
}

interface CompiledRoute {
  /** Rules for the sing-box config, in execution order. */
  rules: Record<string, unknown>[];
  /** Human-readable mirror of the config rules, same order. */
  views: RuleView[];
  ruleSets: RuleSetDef[];
  finalTarget: RouteTarget;
  resolveNeeded: boolean;
  /** Domain matchers of direct rules that run before `resolve` — DNS routes these to the local resolver. */
  dnsDirectMatchers: Record<string, unknown>[];
}

/** Pick the routing rules of the selected server's subscription (or the first subscription that has any). */
export function pickSubscriptionRules(
  defaultServerId: string | null,
  servers: ServerProfile[],
  subscriptions?: Subscription[] | null,
): SubRouteRule[] | null {
  const list = subscriptions ?? [];
  const server = servers.find((s) => s.id === defaultServerId) ?? null;
  if (server?.subscriptionId) {
    const own = list.find((s) => s.id === server.subscriptionId)?.routing;
    if (own && own.length) return own;
  }
  const first = list.find((s) => s.routing && s.routing.length);
  return first?.routing ?? null;
}

function compileRoute(mode: RoutingMode, rawToggles: Partial<RuleToggles> | null | undefined, opts: CompileOptions): CompiledRoute {
  const includeRuleSets = opts.includeRuleSets !== false;
  const includeDisabled = !!opts.includeDisabled;
  const toggles = normalizeRuleToggles(rawToggles ?? DEFAULT_RULE_TOGGLES);
  // Only "rules" mode exposes per-rule switches; smart is a fixed preset and all/subscription ignore them.
  const configurable = mode === 'rules';
  const active = (key: RuleToggleKey) => !configurable || toggles[key];

  const rules: Record<string, unknown>[] = [];
  const views: RuleView[] = [];
  const ruleSets: RuleSetDef[] = [];
  const dnsDirectMatchers: Record<string, unknown>[] = [];
  const seenDns = new Set<string>();
  const addDnsDirect = (matcher: Record<string, unknown>) => {
    const key = JSON.stringify(matcher);
    if (seenDns.has(key)) return;
    seenDns.add(key);
    dnsDirectMatchers.push(matcher);
  };

  if (opts.blockIpv6) {
    // Android's tun advertises IPv6 even when the VPN server has no IPv6 egress. Without this, apps
    // (and Android Private DNS / cached AAAA) pick IPv6 destinations, the proxy silently drops them
    // and Chrome reports ERR_CONNECTION_CLOSED / QUIC errors. Rejecting IPv6 before sniff makes the
    // core answer with TCP RST / ICMPv6 unreachable immediately so clients fall back to IPv4.
    rules.push({ ip_cidr: ['::/0'], action: 'reject', method: 'default', no_drop: true });
  }
  rules.push(
    { action: 'sniff', timeout: '300ms' },
    { protocol: 'dns', action: 'hijack-dns' },
    { ip_is_private: true, action: 'route', outbound: DIRECT_TAG },
    { domain_suffix: [...LOCAL_DOMAIN_SUFFIXES], action: 'route', outbound: DIRECT_TAG },
  );
  views.push(
    { id: 'private', title: 'Локальные сети', detail: '192.168.0.0/16 · 10.0.0.0/8 · 172.16.0.0/12 · 127.0.0.0/8', target: 'direct', kind: 'rule' },
    { id: 'local-domains', title: 'Локальные имена', detail: 'lan · local · localhost · home.arpa', target: 'direct', kind: 'rule' },
  );

  // Per-application rules: process_name via find_process on desktop, package_name on Android.
  const appKind = opts.appRuleKind === 'package' ? 'package' : 'process';
  for (const ar of normalizeAppRules(opts.appRules ?? []).filter((r) => r.enabled)) {
    const matcher = appKind === 'package' ? { package_name: [ar.process] } : { process_name: [ar.process] };
    rules.push(actionRule(matcher, ar.target));
    views.push({
      id: `app-${ar.id}`,
      title: ar.label || ar.process,
      detail: appKind === 'package' ? 'приложение · по имени пакета' : 'приложение · по имени процесса',
      target: ar.target,
      kind: 'app',
    });
  }

  // Custom rules: domain-based matchers run before the built-in presets so explicit user choices
  // override them; IP-based matchers need both the domain rules and preset lists to keep priority.
  const customStage1: { rule: CustomRouteRule; m: Matcher }[] = [];
  const customStage2: { rule: CustomRouteRule; m: Matcher }[] = [];
  if (mode === 'smart' || mode === 'rules') {
    for (const rule of normalizeCustomRules(opts.customRules ?? []).filter((r) => r.enabled)) {
      const m = buildMatcher(rule.kind, rule.value, 'custom', ruleSets, includeRuleSets);
      if (!m) continue;
      if (m.requiresRuleSet && !includeRuleSets) continue;
      (m.needsResolve ? customStage2 : customStage1).push({ rule, m });
    }
  }
  for (const { rule, m } of customStage1) {
    rules.push(actionRule(m.sb, rule.target));
    if (rule.target === 'direct') addDnsDirect(m.sb);
    views.push({
      id: `custom-${rule.id}`,
      title: KIND_TITLES_RU[rule.kind] ?? rule.kind,
      detail: rule.value,
      target: rule.target,
      kind: 'rule',
      ruleKind: rule.kind,
      ...(m.requiresRuleSet ? { requiresRuleSet: true } : {}),
    });
  }

  let finalTarget: RouteTarget = 'proxy';
  let finalDetail = 'трафик, не совпавший с правилами выше';
  let resolveNeeded = false;

  if (mode === 'smart' || mode === 'rules') {
    // Presets run in this order: ads blocked first (including RU ad domains), then RU direct.
    const ads: { key: RuleToggleKey; sb: Record<string, unknown>; view: Omit<RuleView, 'toggleKey' | 'enabled'> } = {
      key: 'ads',
      sb: actionRule({ rule_set: ['geosite-ads'] }, 'block'),
      view: { id: 'ads', title: 'Реклама и трекеры', detail: 'rule-set: geosite-ads', target: 'block', kind: 'rule', requiresRuleSet: true },
    };
    const ruDomains = {
      key: 'ruDomains' as RuleToggleKey,
      sb: actionRule({ rule_set: ['geosite-ru'] }, 'direct'),
      view: { id: 'ru-domains', title: 'Российские домены', detail: 'rule-set: geosite-ru', target: 'direct', kind: 'rule', requiresRuleSet: true } as Omit<RuleView, 'toggleKey' | 'enabled'>,
    };
    const ruIp = {
      key: 'ruIp' as RuleToggleKey,
      sb: actionRule({ rule_set: ['geoip-ru'] }, 'direct'),
      view: { id: 'ru-ip', title: 'Российские IP', detail: 'rule-set: geoip-ru', target: 'direct', kind: 'rule', requiresRuleSet: true } as Omit<RuleView, 'toggleKey' | 'enabled'>,
    };
    const addPreset = (preset: typeof ads | typeof ruDomains | typeof ruIp, tag: string, url: string) => {
      const on = active(preset.key);
      if (on) {
        if (!includeRuleSets) return;
        if (!ruleSets.some((r) => r.tag === tag)) ruleSets.push({ tag, url });
        rules.push(preset.sb);
        if (preset === ruDomains) addDnsDirect({ rule_set: [tag] });
      } else if (!(configurable && includeDisabled && includeRuleSets)) {
        return;
      }
      views.push({
        ...preset.view,
        ...(configurable ? { toggleKey: preset.key, enabled: on } : {}),
      });
    };
    addPreset(ads, 'geosite-ads', RULE_SET_URLS.ads);
    addPreset(ruDomains, 'geosite-ru', RULE_SET_URLS.ruDomains);

    if (customStage2.length || (active('ruIp') && includeRuleSets)) {
      resolveNeeded = true;
      rules.push({ action: 'resolve' });
    }
    for (const { rule, m } of customStage2) {
      rules.push(actionRule(m.sb, rule.target));
      views.push({
        id: `custom-${rule.id}`,
        title: KIND_TITLES_RU[rule.kind] ?? rule.kind,
        detail: rule.value,
        target: rule.target,
        kind: 'rule',
        ruleKind: rule.kind,
        ...(m.requiresRuleSet ? { requiresRuleSet: true } : {}),
      });
    }
    addPreset(ruIp, 'geoip-ru', RULE_SET_URLS.ruIp);
  }

  if (mode === 'all') finalDetail = 'весь трафик через туннель';

  if (mode === 'subscription') {
    const subRules = opts.subscriptionRules ?? [];
    const hasSubRules = subRules.length > 0;
    const stage1: Record<string, unknown>[] = [];
    const stage2: Record<string, unknown>[] = [];
    const stage1Views: RuleView[] = [];
    const stage2Views: RuleView[] = [];
    // Index across all sub rules keeps view ids stable even when some rules are skipped.
    for (let i = 0; i < subRules.length; i++) {
      const r = subRules[i];
      if (r.kind === 'final') {
        finalTarget = r.target;
        continue;
      }
      const m = buildMatcher(r.kind, r.value, 'sub', ruleSets, includeRuleSets);
      if (!m) continue;
      if (m.requiresRuleSet && !includeRuleSets) continue;
      const sb = actionRule(m.sb, r.target);
      const view: RuleView = {
        id: `sub-${i}`,
        title: KIND_TITLES_RU[r.kind] ?? r.kind,
        detail: r.value,
        target: r.target,
        kind: 'rule',
        ruleKind: r.kind,
        ...(m.requiresRuleSet ? { requiresRuleSet: true } : {}),
      };
      if (m.needsResolve) {
        stage2.push(sb);
        stage2Views.push(view);
      } else {
        stage1.push(sb);
        stage1Views.push(view);
        if (r.target === 'direct') addDnsDirect(m.sb);
      }
    }
    rules.push(...stage1);
    views.push(...stage1Views);
    if (stage2.length) {
      resolveNeeded = true;
      rules.push({ action: 'resolve' });
      rules.push(...stage2);
      views.push(...stage2Views);
    }
    finalDetail = !hasSubRules
      ? 'весь трафик через туннель'
      : finalTarget === 'direct'
        ? 'напрямую — по правилам подписки'
        : finalTarget === 'block'
          ? 'блокировать — по правилам подписки'
          : 'через туннель — по правилам подписки';
    if (hasSubRules && finalTarget === 'block') {
      // route.final cannot point at reject; a catch-all reject before the final outbound blocks everything else.
      rules.push({ action: 'reject', method: 'default' });
    }
  }

  views.push({ id: 'final', title: 'Всё остальное', detail: finalDetail, target: finalTarget, kind: 'final' });
  return { rules, views, ruleSets, finalTarget, resolveNeeded, dnsDirectMatchers };
}

export function routePlan(
  mode: RoutingMode,
  rawToggles?: Partial<RuleToggles> | null,
  opts: {
    includeDisabled?: boolean;
    appRules?: AppRule[] | null;
    appRuleKind?: 'process' | 'package';
    customRules?: CustomRouteRule[] | null;
    subscriptionRules?: SubRouteRule[] | null;
  } = {},
): { rules: RuleView[]; ruleSets: RuleSetDef[]; finalDirect: boolean } {
  const compiled = compileRoute(mode, rawToggles, {
    includeRuleSets: true,
    includeDisabled: opts.includeDisabled,
    appRules: opts.appRules,
    appRuleKind: opts.appRuleKind,
    customRules: opts.customRules,
    subscriptionRules: opts.subscriptionRules,
  });
  return { rules: compiled.views, ruleSets: compiled.ruleSets, finalDirect: compiled.finalTarget === 'direct' };
}

export function describeRules(
  mode: RoutingMode,
  includeRuleSets: boolean,
  rawToggles?: Partial<RuleToggles> | null,
  appRules?: AppRule[] | null,
  subscriptionRules?: SubRouteRule[] | null,
  customRules?: CustomRouteRule[] | null,
  appRuleKind?: 'process' | 'package',
): RulesView {
  const compiled = compileRoute(mode, rawToggles, {
    includeRuleSets,
    includeDisabled: true,
    appRules,
    appRuleKind,
    customRules,
    subscriptionRules,
  });
  return {
    mode,
    modeLabel: MODE_LABEL_RU[mode],
    rules: compiled.views,
    dns: ['dns-local → системный резолвер', 'dns-remote → https://1.1.1.1/dns-query через туннель'],
    ruleSets: compiled.ruleSets,
  };
}

function buildDns(
  mode: 'tunnel' | 'probe',
  hasProxy: boolean,
  dnsDirectMatchers: Record<string, unknown>[],
  blockIpv6: boolean,
): Record<string, unknown> {
  if (mode === 'probe') {
    return {
      servers: [{ type: 'local', tag: 'dns-local' }],
      final: 'dns-local',
      strategy: 'prefer_ipv4',
    };
  }
  const dnsRules: Record<string, unknown>[] = [
    { domain_suffix: [...LOCAL_DOMAIN_SUFFIXES], action: 'route', server: 'dns-local' },
  ];
  // Direct rules (RU domains, user/subscription direct domains): resolve locally so CDNs return
  // nearby addresses and direct traffic never depends on the tunnel's DNS.
  for (const matcher of dnsDirectMatchers) {
    dnsRules.push({ ...matcher, action: 'route', server: 'dns-local' });
  }
  return {
    servers: [
      { type: 'local', tag: 'dns-local' },
      {
        type: 'https',
        tag: 'dns-remote',
        server: '1.1.1.1',
        server_port: 443,
        path: '/dns-query',
        tls: { enabled: true, server_name: 'cloudflare-dns.com' },
        ...(hasProxy ? { detour: PROXY_TAG } : {}),
      },
    ],
    rules: dnsRules,
    final: hasProxy ? 'dns-remote' : 'dns-local',
    strategy: blockIpv6 ? 'ipv4_only' : 'prefer_ipv4',
    cache_capacity: 4096,
    reverse_mapping: true,
  };
}

export function buildConfig(opts: BuildOptions): BuiltConfig {
  const includeRuleSets = opts.includeRuleSets !== false;
  const visible = opts.servers.filter((s) => !s.hidden);
  const tagByServerId: Record<string, string> = {};
  const serverIdByTag: Record<string, string> = {};
  const outbounds: Record<string, unknown>[] = [];
  const endpoints: Record<string, unknown>[] = [];
  const endpointServerIds: string[] = [];
  const memberTags: string[] = [];

  for (const s of visible) {
    const tag = serverTag(s.id);
    tagByServerId[s.id] = tag;
    serverIdByTag[tag] = s.id;
    // Xray balancer ("auto"): run sing-box urltest over the member outbounds. Member tags are
    // referenced only by the group; the selector still switches to the group by its single tag.
    const groupMembers = (s.group?.outbounds ?? []).filter((o) => !!o && typeof o === 'object' && !isEndpointOutbound(o));
    if (groupMembers.length > 0) {
      const groupTags: string[] = [];
      groupMembers.forEach((m, i) => {
        const memberTag = `${tag}-m${i}`;
        outbounds.push({ ...m, tag: memberTag });
        groupTags.push(memberTag);
      });
      outbounds.push({
        type: 'urltest',
        tag,
        outbounds: groupTags,
        url: PROBE_URL_PRIMARY,
        interval: '3m',
        tolerance: 50,
        idle_timeout: '30m',
        interrupt_exist_connections: false,
      });
      memberTags.push(tag);
      continue;
    }
    const base = { ...s.outbound, tag };
    if (isEndpointOutbound(base)) {
      endpoints.push(base);
      endpointServerIds.push(s.id);
    } else {
      outbounds.push(base);
    }
    memberTags.push(tag);
  }
  const hasProxy = memberTags.length > 0;
  const defaultTag =
    (opts.defaultServerId && tagByServerId[opts.defaultServerId]) || memberTags[0] || DIRECT_TAG;

  // Selector: every visible server is a member, so switching = one atomic Clash API PUT.
  const selector: Record<string, unknown> = {
    type: 'selector',
    tag: PROXY_TAG,
    outbounds: hasProxy ? [...memberTags, DIRECT_TAG] : [DIRECT_TAG],
    default: defaultTag,
    interrupt_exist_connections: false,
  };
  const allOutbounds = [selector, ...outbounds, { type: 'direct', tag: DIRECT_TAG }];

  const appRules = normalizeAppRules(opts.settings.appRules);
  const customRules = normalizeCustomRules(opts.settings.customRules);
  const subRules = opts.settings.routingMode === 'subscription' ? pickSubscriptionRules(opts.defaultServerId, opts.servers, opts.subscriptions) : null;
  const blockIpv6 = opts.mode === 'tunnel' && !!opts.blockIpv6;
  const compiled = compileRoute(opts.settings.routingMode, opts.settings.rulesConfig, {
    includeRuleSets,
    includeDisabled: false,
    appRules,
    appRuleKind: opts.appRuleKind,
    customRules,
    subscriptionRules: subRules,
    blockIpv6,
  });
  const ruleSetDefs = compiled.ruleSets.map((rs) => ({
    type: 'remote',
    tag: rs.tag,
    format: 'binary',
    url: rs.url,
    update_interval: '1d',
    download_detour: PROXY_TAG,
  }));

  const config: Record<string, unknown> = {
    log: { level: opts.logLevel ?? 'info', timestamp: true },
    dns: buildDns(opts.mode, hasProxy, compiled.dnsDirectMatchers, blockIpv6),
    inbounds: [],
    outbounds: allOutbounds,
    route: {
      rules: compiled.rules,
      ...(ruleSetDefs.length ? { rule_set: ruleSetDefs } : {}),
      final: hasProxy && compiled.finalTarget !== 'direct' ? PROXY_TAG : DIRECT_TAG,
      auto_detect_interface: true,
      default_domain_resolver: 'dns-local',
      find_process: opts.mode === 'tunnel',
    },
    experimental: {
      clash_api: {
        external_controller: `127.0.0.1:${opts.clashPort}`,
        secret: opts.clashSecret,
      },
      // sing-box 1.14: cache_file lives under experimental (verified against schema-1.14.9.json).
      ...(opts.cachePath ? { cache_file: { enabled: true, path: opts.cachePath } } : {}),
    },
  };
  if (endpoints.length) config.endpoints = endpoints;

  if (opts.mode === 'tunnel') {
    if (opts.settings.connectionMode === 'tun') {
      config.inbounds = [
        {
          type: 'tun',
          tag: 'tun-in',
          interface_name: 'dizo-tun',
          address: ['172.19.0.1/30', 'fdfe:dcba:9876::1/126'],
          mtu: 9000,
          auto_route: true,
          strict_route: true,
          stack: 'mixed',
          dns_mode: 'hijack',
          route_exclude_address: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', 'fc00::/7'],
        },
      ];
    } else {
      config.inbounds = [
        {
          type: 'mixed',
          tag: 'mixed-in',
          listen: '127.0.0.1',
          listen_port: opts.proxyPort,
        },
      ];
    }
  }
  return {
    config,
    tagByServerId,
    serverIdByTag,
    ruleViews: describeRules(opts.settings.routingMode, includeRuleSets, opts.settings.rulesConfig, appRules, subRules, customRules, opts.appRuleKind),
    endpointServerIds,
  };
}
