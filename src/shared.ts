export const STORAGE_KEY = 'settings';
export const SESSION_GROUP_BINDINGS_KEY = 'groupBindings';

export const GROUP_COLORS = [
  'grey',
  'blue',
  'red',
  'yellow',
  'green',
  'pink',
  'purple',
  'cyan',
  'orange',
] as const;

export const PULL_REQUEST_STATUSES = ['open', 'merged', 'closed'] as const;
export const BOOLEAN_CONDITIONS = ['any', 'yes', 'no'] as const;

export type TabGroupColor = (typeof GROUP_COLORS)[number];
export type PullRequestStatus = (typeof PULL_REQUEST_STATUSES)[number];
export type BooleanCondition = (typeof BOOLEAN_CONDITIONS)[number];

export type PullRequestGroup = {
  id: string;
  name: string;
  color: TabGroupColor;
  condition: {
    org: string;
    repo: string;
    statuses: PullRequestStatus[];
    openedByMe: BooleanCondition;
    reviewRequested: BooleanCondition;
  };
};

export type ExtensionSettings = {
  groups: PullRequestGroup[];
};

export type PullRequestMatchContext = {
  owner: string;
  repo: string;
  number: string;
  url: string;
  canonicalUrl: string;
  status: PullRequestStatus;
  isOpenedByMe: boolean | null;
  isReviewRequested: boolean | null;
};

export type PullRequestFacts = {
  status: PullRequestStatus | null;
  isOpenedByMe: boolean | null;
  isReviewRequested: boolean | null;
};

export const COLOR_LABELS: Record<TabGroupColor, string> = {
  grey: 'Grey',
  blue: 'Blue',
  red: 'Red',
  yellow: 'Yellow',
  green: 'Green',
  pink: 'Pink',
  purple: 'Purple',
  cyan: 'Cyan',
  orange: 'Orange',
};

// Matches Chromium tab group colors from chrome/browser/resources/tab_search/tab_group_shared_vars.css.
export const COLOR_SWATCH_HEX_LIGHT: Record<TabGroupColor, string> = {
  grey: '#5f6368',
  blue: '#1a73e8',
  red: '#d93025',
  yellow: '#e37400',
  green: '#1e8e3e',
  pink: '#d01884',
  purple: '#9334e6',
  cyan: '#007b83',
  orange: '#fa903e',
};

export const COLOR_SWATCH_HEX_DARK: Record<TabGroupColor, string> = {
  grey: '#bdc1c6',
  blue: '#7baaf7',
  red: '#e67c73',
  yellow: '#f7cb4d',
  green: '#57bb8a',
  pink: '#ff8bcb',
  purple: '#d7aefb',
  cyan: '#78d9ec',
  orange: '#fcad70',
};

export const STATUS_LABELS: Record<PullRequestStatus, string> = {
  open: 'Open',
  merged: 'Merged',
  closed: 'Closed',
};

export const BOOLEAN_CONDITION_LABELS: Record<BooleanCondition, string> = {
  any: 'Any',
  yes: 'Yes',
  no: 'No',
};

export function createDefaultSettings(): ExtensionSettings {
  return {
    groups: [
      {
        id: 'default-group',
        name: 'Github Pull Requests',
        color: 'blue',
        condition: {
          org: '*',
          repo: '*',
          statuses: [...PULL_REQUEST_STATUSES],
          openedByMe: 'any',
          reviewRequested: 'any',
        },
      },
    ],
  };
}

export function createBlankGroup(): PullRequestGroup {
  return {
    id: createGroupId(),
    name: 'New Group',
    color: 'green',
    condition: {
      org: '*',
      repo: '*',
      statuses: [...PULL_REQUEST_STATUSES],
      openedByMe: 'any',
      reviewRequested: 'any',
    },
  };
}

export function normalizeStoredSettings(raw: unknown): ExtensionSettings {
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { groups?: unknown[] }).groups)) {
    return { groups: [] };
  }

  const groups = (raw as { groups: unknown[] }).groups
    .map((group) => normalizeGroup(group))
    .filter((group): group is PullRequestGroup => group !== null);

  return { groups };
}

export function sanitizeEditableSettings(settings: ExtensionSettings): ExtensionSettings {
  return {
    groups: settings.groups.map((group, index) => ({
      ...group,
      id: group.id || createGroupId(),
      name: group.name.trim() || `GitHub PR Group ${index + 1}`,
      color: isTabGroupColor(group.color) ? group.color : 'blue',
      condition: {
        org: sanitizePattern(group.condition.org),
        repo: sanitizePattern(group.condition.repo),
        statuses: sanitizeStatuses(group.condition.statuses),
        openedByMe: sanitizeBooleanCondition(group.condition.openedByMe),
        reviewRequested: sanitizeBooleanCondition(group.condition.reviewRequested),
      },
    })),
  };
}

export function wildcardMatches(pattern: string, value: string): boolean {
  const normalizedPattern = sanitizePattern(pattern);
  if (normalizedPattern === '*') {
    return true;
  }

  const escapedPattern = normalizedPattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\*/g, '.*');
  const matcher = new RegExp(`^${escapedPattern}$`, 'i');
  return matcher.test(value);
}

export function matchesGroup(group: PullRequestGroup, context: PullRequestMatchContext): boolean {
  return (
    wildcardMatches(group.condition.org, context.owner) &&
    wildcardMatches(group.condition.repo, context.repo) &&
    group.condition.statuses.includes(context.status) &&
    matchesBooleanCondition(group.condition.openedByMe, context.isOpenedByMe) &&
    matchesBooleanCondition(group.condition.reviewRequested, context.isReviewRequested)
  );
}

export function parseStatusLabel(value: string | null | undefined): PullRequestStatus | null {
  if (!value) {
    return null;
  }

  const normalized = value.trim().toLowerCase();

  if (normalized.includes('merged')) {
    return 'merged';
  }

  if (normalized.includes('closed')) {
    return 'closed';
  }

  if (normalized.includes('open')) {
    return 'open';
  }

  return null;
}

function normalizeGroup(raw: unknown): PullRequestGroup | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }

  const candidate = raw as Partial<PullRequestGroup> & { condition?: Partial<PullRequestGroup['condition']> };
  const name = typeof candidate.name === 'string' ? candidate.name.trim() : '';
  const org = typeof candidate.condition?.org === 'string' ? candidate.condition.org : '*';
  const repo = typeof candidate.condition?.repo === 'string' ? candidate.condition.repo : '*';

  return {
    id: typeof candidate.id === 'string' && candidate.id.trim() ? candidate.id : createGroupId(),
    name: name || 'GitHub PR Group',
    color: isTabGroupColor(candidate.color) ? candidate.color : 'blue',
    condition: {
      org: sanitizePattern(org),
      repo: sanitizePattern(repo),
      statuses: sanitizeStatuses(candidate.condition?.statuses),
      openedByMe: sanitizeBooleanCondition(candidate.condition?.openedByMe),
      reviewRequested: sanitizeBooleanCondition(candidate.condition?.reviewRequested),
    },
  };
}

function sanitizePattern(value: string | undefined): string {
  const trimmed = value?.trim() ?? '';
  return trimmed || '*';
}

function sanitizeStatuses(value: unknown): PullRequestStatus[] {
  const validStatuses = Array.isArray(value)
    ? value.filter((status): status is PullRequestStatus => typeof status === 'string' && isPullRequestStatus(status))
    : [];

  return validStatuses.length > 0 ? [...new Set(validStatuses)] : [...PULL_REQUEST_STATUSES];
}

function sanitizeBooleanCondition(value: unknown): BooleanCondition {
  return typeof value === 'string' && isBooleanCondition(value) ? value : 'any';
}

function matchesBooleanCondition(condition: BooleanCondition, value: boolean | null): boolean {
  if (condition === 'any') {
    return true;
  }

  if (value === null) {
    return false;
  }

  return condition === 'yes' ? value : !value;
}

function isTabGroupColor(value: unknown): value is TabGroupColor {
  return typeof value === 'string' && GROUP_COLORS.includes(value as TabGroupColor);
}

function isPullRequestStatus(value: unknown): value is PullRequestStatus {
  return typeof value === 'string' && PULL_REQUEST_STATUSES.includes(value as PullRequestStatus);
}

function isBooleanCondition(value: unknown): value is BooleanCondition {
  return typeof value === 'string' && BOOLEAN_CONDITIONS.includes(value as BooleanCondition);
}

function createGroupId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  return `group-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}
