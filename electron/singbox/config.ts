// sing-box config builder — validated against v1.14.9 (`sing-box check` / `schema` in research/singbox).
// One builder feeds both the running core and the "Active rules" screen, so what the UI says is
// literally what the core is doing.
import {
  DEFAULT_RULE_TOGGLES,
  normalizeAppRules,
  normalizeRuleToggles,
  type AppRule,
  type AppSettings,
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

export const RULE_SET_URLS = {
  ruDomains: 'https://cdn.jsdelivr.net/gh/SagerNet/sing-geosite@rule-set/geosite-category-ru.srs',
  ruIp: 'https://cdn.jsdelivr.net/gh/SagerNet/sing-geoip@rule-set/geoip-ru.srs',
  ads: 'https://cdn.jsdelivr.net/gh/SagerNet/sing-geosite@rule-set/geosite-category-ads-all.srs',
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
  settings: Pick<AppSettings, 'routingMode' | 'connectionMode'> & { rulesConfig?: Partial<RuleToggles> | null; appRules?: AppRule[] | null };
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

const SUB_KIND_TITLES: Record<string, string> = {
  domain: 'Домен',
  'domain-suffix': 'Домен и поддомены',
  'domain-keyword': 'Домен содержит',
  'ip-cidr': 'IP-адреса',
  geoip: 'Страна IP',
  'process-name': 'Приложение',
};

function translateSubRules(
  subRules: SubRouteRule[],
  includeRuleSets: boolean,
): { rules: Record<string, unknown>[]; ruleSets: { tag: string; url: string }[]; views: RuleView[]; finalTarget: RouteTarget } {
  const rules: Record<string, unknown>[] = [];
  const ruleSets: { tag: string; url: string }[] = [];
  const views: RuleView[] = [];
  let finalTarget: RouteTarget = 'proxy';
  subRules.forEach((r, i) => {
    if (r.kind === 'final') {
      finalTarget = r.target;
      return;
    }
    const matcher: Record<string, unknown> = {};
    let requiresRuleSet = false;
    switch (r.kind) {
      case 'domain':
        matcher.domain = [r.value];
        break;
      case 'domain-suffix':
        matcher.domain_suffix = [r.value];
        break;
      case 'domain-keyword':
        matcher.domain_keyword = [r.value];
        break;
      case 'ip-cidr':
        matcher.ip_cidr = [r.value];
        break;
      case 'process-name':
        matcher.process_name = [r.value];
        break;
      case 'geoip': {
        if (!includeRuleSets) return;
        const code = r.value.toLowerCase().replace(/[^a-z0-9_-]/g, '');
        if (!code) return;
        const tag = `sub-geoip-${code}`;
        if (!ruleSets.some((x) => x.tag === tag)) {
          ruleSets.push({ tag, url: `https://cdn.jsdelivr.net/gh/SagerNet/sing-geoip@rule-set/geoip-${code}.srs` });
        }
        matcher.rule_set = [tag];
        requiresRuleSet = true;
        break;
      }
      default:
        return;
    }
    rules.push(
      r.target === 'block'
        ? { ...matcher, action: 'reject', method: 'default' }
        : { ...matcher, action: 'route', outbound: r.target === 'direct' ? DIRECT_TAG : PROXY_TAG },
    );
    views.push({
      id: `sub-${i}`,
      title: SUB_KIND_TITLES[r.kind] ?? r.kind,
      detail: r.value,
      target: r.target,
      kind: 'rule',
      ...(requiresRuleSet ? { requiresRuleSet: true } : {}),
    });
  });
  return { rules, ruleSets, views, finalTarget };
}

export function routePlan(
  mode: RoutingMode,
  rawToggles?: Partial<RuleToggles> | null,
  opts: { includeDisabled?: boolean; appRules?: AppRule[] | null; subscriptionRules?: SubRouteRule[] | null } = {},
): { rules: RuleView[]; ruleSets: { tag: string; url: string }[]; finalDirect: boolean } {
  const toggles = normalizeRuleToggles(rawToggles ?? DEFAULT_RULE_TOGGLES);
  // Only "rules" mode exposes per-rule switches; smart is a fixed preset and all/subscription ignore them.
  const configurable = mode === 'rules';
  const active = (key: RuleToggleKey) => !configurable || toggles[key];
  const showDisabled = configurable && !!opts.includeDisabled;

  const ruleSets: { tag: string; url: string }[] = [];
  if (mode === 'smart' || mode === 'rules') {
    if (active('ruDomains')) ruleSets.push({ tag: 'geosite-ru', url: RULE_SET_URLS.ruDomains });
    if (active('ruIp')) ruleSets.push({ tag: 'geoip-ru', url: RULE_SET_URLS.ruIp });
    if (active('ads')) ruleSets.push({ tag: 'geosite-ads', url: RULE_SET_URLS.ads });
  }

  const rules: RuleView[] = [
    { id: 'private', title: 'Локальные сети', detail: '192.168.0.0/16 · 10.0.0.0/8 · 172.16.0.0/12 · 127.0.0.0/8', target: 'direct', kind: 'rule' },
    { id: 'local-domains', title: 'Локальные имена', detail: 'lan · local · localhost · home.arpa', target: 'direct', kind: 'rule' },
  ];

  for (const ar of normalizeAppRules(opts.appRules ?? []).filter((r) => r.enabled)) {
    rules.push({ id: `app-${ar.id}`, title: ar.process, detail: 'приложение · по имени процесса', target: ar.target, kind: 'app' });
  }

  if (mode === 'smart' || mode === 'rules') {
    const optional: { key: RuleToggleKey; id: string; title: string; detail: string; target: string }[] = [
      { key: 'ruDomains', id: 'ru-domains', title: 'Российские домены', detail: 'rule-set: geosite-ru', target: 'direct' },
      { key: 'ruIp', id: 'ru-ip', title: 'Российские IP', detail: 'rule-set: geoip-ru', target: 'direct' },
      { key: 'ads', id: 'ads', title: 'Реклама и трекеры', detail: 'rule-set: geosite-ads', target: 'block' },
    ];
    for (const r of optional) {
      if (!active(r.key) && !showDisabled) continue;
      rules.push({
        id: r.id,
        title: r.title,
        detail: r.detail,
        target: r.target,
        kind: 'rule',
        requiresRuleSet: true,
        ...(configurable ? { toggleKey: r.key, enabled: toggles[r.key] } : {}),
      });
    }
  }
  let finalTarget: RouteTarget = 'proxy';
  let finalDetail = 'трафик, не совпавший с правилами выше';
  if (mode === 'all') finalDetail = 'весь трафик через туннель';
  if (mode === 'subscription') {
    const hasSubRules = !!opts.subscriptionRules && opts.subscriptionRules.length > 0;
    const sub = translateSubRules(opts.subscriptionRules ?? [], true);
    rules.push(...sub.views);
    ruleSets.push(...sub.ruleSets);
    finalTarget = hasSubRules ? sub.finalTarget : 'proxy';
    finalDetail = !hasSubRules
      ? 'весь трафик через туннель'
      : finalTarget === 'direct'
        ? 'напрямую — по правилам подписки'
        : finalTarget === 'block'
          ? 'блокировать — по правилам подписки'
          : 'через туннель — по правилам подписки';
  }
  rules.push({ id: 'final', title: 'Всё остальное', detail: finalDetail, target: finalTarget, kind: 'final' });
  return { rules, ruleSets, finalDirect: finalTarget === 'direct' };
}

export function describeRules(
  mode: RoutingMode,
  includeRuleSets: boolean,
  rawToggles?: Partial<RuleToggles> | null,
  appRules?: AppRule[] | null,
  subscriptionRules?: SubRouteRule[] | null,
): RulesView {
  // Disabled rules are kept in the view with enabled:false so the UI can render their switches.
  const plan = routePlan(mode, rawToggles, { includeDisabled: true, appRules, subscriptionRules });
  // Without remote rule-sets those rules are not in the config, so they must not be listed as active.
  const rules = includeRuleSets
    ? plan.rules
    : plan.rules.filter((r) => r.id !== 'ru-domains' && r.id !== 'ru-ip' && r.id !== 'ads' && !r.requiresRuleSet);
  return {
    mode,
    modeLabel: MODE_LABEL_RU[mode],
    rules,
    dns: ['dns-local → системный резолвер', 'dns-remote → https://1.1.1.1/dns-query через туннель'],
    ruleSets: includeRuleSets ? plan.ruleSets : [],
  };
}

function buildDns(mode: 'tunnel' | 'probe', opts: BuildOptions, hasProxy: boolean) {
  if (mode === 'probe') {
    return {
      servers: [{ type: 'local', tag: 'dns-local' }],
      final: 'dns-local',
      strategy: 'prefer_ipv4',
    };
  }
  const dns: Record<string, unknown> = {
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
    rules: [
      {
        domain_suffix: ['lan', 'local', 'localhost', 'home.arpa'],
        action: 'route',
        server: 'dns-local',
      },
    ],
    final: hasProxy ? 'dns-remote' : 'dns-local',
    strategy: 'prefer_ipv4',
    cache_capacity: 4096,
    reverse_mapping: true,
  };
  void opts;
  return dns;
}

function buildRouteRules(
  mode: RoutingMode,
  includeRuleSets: boolean,
  rawToggles?: Partial<RuleToggles> | null,
  appRules?: AppRule[] | null,
  subscriptionRules?: SubRouteRule[] | null,
  blockIpv6 = false,
): { rules: Record<string, unknown>[]; finalDirect: boolean } {
  const toggles = normalizeRuleToggles(rawToggles ?? DEFAULT_RULE_TOGGLES);
  const configurable = mode === 'rules';
  const active = (key: RuleToggleKey) => !configurable || toggles[key];
  const rules: Record<string, unknown>[] = [];
  // Android's tun advertises IPv6 even when the VPN server has no IPv6 egress. Without this, apps
  // (and Android Private DNS / cached AAAA) pick IPv6 destinations, the proxy silently drops them
  // and Chrome reports ERR_CONNECTION_CLOSED / QUIC errors. Rejecting IPv6 before sniff makes the
  // core answer with TCP RST / ICMPv6 unreachable immediately so clients fall back to IPv4.
  if (blockIpv6) {
    rules.push({ ip_cidr: ['::/0'], action: 'reject', method: 'default', no_drop: true });
  }
  rules.push(
    { action: 'sniff', timeout: '300ms' },
    { protocol: 'dns', action: 'hijack-dns' },
    { ip_is_private: true, action: 'route', outbound: DIRECT_TAG },
    { domain_suffix: ['local', 'lan', 'localhost', 'home.arpa'], action: 'route', outbound: DIRECT_TAG },
  );
  // Per-application rules (desktop: matched by process name via find_process).
  for (const ar of normalizeAppRules(appRules ?? []).filter((r) => r.enabled)) {
    rules.push(
      ar.target === 'block'
        ? { process_name: [ar.process], action: 'reject', method: 'default' }
        : { process_name: [ar.process], action: 'route', outbound: ar.target === 'direct' ? DIRECT_TAG : PROXY_TAG },
    );
  }
  if (mode === 'smart' || mode === 'rules') {
    if (includeRuleSets) {
      if (active('ruDomains')) rules.push({ rule_set: ['geosite-ru'], action: 'route', outbound: DIRECT_TAG });
      if (active('ruIp')) rules.push({ rule_set: ['geoip-ru'], action: 'route', outbound: DIRECT_TAG });
      if (active('ads')) rules.push({ rule_set: ['geosite-ads'], action: 'reject', method: 'default' });
    }
  }
  let finalDirect = false;
  if (mode === 'subscription') {
    const sub = translateSubRules(subscriptionRules ?? [], includeRuleSets);
    rules.push(...sub.rules);
    if (sub.finalTarget === 'direct') finalDirect = true;
    else if (sub.finalTarget === 'block') rules.push({ action: 'reject', method: 'default' });
  }
  return { rules, finalDirect };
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
  const subRules = opts.settings.routingMode === 'subscription' ? pickSubscriptionRules(opts.defaultServerId, opts.servers, opts.subscriptions) : null;
  const plan = routePlan(opts.settings.routingMode, opts.settings.rulesConfig, {
    appRules,
    subscriptionRules: subRules,
  });
  const builtRoute = buildRouteRules(
    opts.settings.routingMode,
    includeRuleSets,
    opts.settings.rulesConfig,
    appRules,
    subRules,
    opts.mode === 'tunnel' && !!opts.blockIpv6,
  );
  const routeRules = builtRoute.rules;
  const ruleSetDefs = includeRuleSets
    ? plan.ruleSets.map((rs) => ({
        type: 'remote',
        tag: rs.tag,
        format: 'binary',
        url: rs.url,
        update_interval: '1d',
        download_detour: PROXY_TAG,
      }))
    : [];

  const config: Record<string, unknown> = {
    log: { level: opts.logLevel ?? 'info', timestamp: true },
    dns: buildDns(opts.mode, opts, hasProxy),
    inbounds: [],
    outbounds: allOutbounds,
    route: {
      rules: routeRules,
      ...(ruleSetDefs.length ? { rule_set: ruleSetDefs } : {}),
      final: hasProxy && !builtRoute.finalDirect ? PROXY_TAG : DIRECT_TAG,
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
          interface_name: 'detent-tun',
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
    ruleViews: describeRules(opts.settings.routingMode, includeRuleSets, opts.settings.rulesConfig, appRules, subRules),
    endpointServerIds,
  };
}
