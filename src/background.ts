import {
  SESSION_GROUP_BINDINGS_KEY,
  STORAGE_KEY,
  createDefaultSettings,
  matchesGroup,
  normalizeStoredSettings,
  type ExtensionSettings,
  type PullRequestFacts,
  type PullRequestGroup,
  type PullRequestMatchContext,
  type PullRequestStatus,
} from './shared.js';

const TAB_GROUP_NONE = -1;
const FACTS_CACHE_TTL_MS = 60_000;

type SessionGroupBindings = Record<string, number>;
type PullRequestUrlInfo = {
  owner: string;
  repo: string;
  number: string;
  url: string;
  canonicalUrl: string;
};

const factsCache = new Map<string, { facts: PullRequestFacts; fetchedAt: number }>();

chrome.runtime.onInstalled.addListener(() => {
  void initializeSettings();
  void regroupAllPullRequestTabs();
});

chrome.runtime.onStartup.addListener(() => {
  void initializeSettings();
  void regroupAllPullRequestTabs();
});

chrome.action.onClicked.addListener(() => {
  void chrome.runtime.openOptionsPage();
});

chrome.tabs.onCreated.addListener((tab: { id?: number }) => {
  if (typeof tab.id === 'number') {
    void evaluateTab(tab.id);
  }
});

chrome.tabs.onUpdated.addListener((tabId: number, changeInfo: { status?: string; url?: string }) => {
  if (changeInfo.url || changeInfo.status === 'complete') {
    void evaluateTab(tabId);
  }
});

chrome.storage.onChanged.addListener((changes: Record<string, unknown>, areaName: string) => {
  if (areaName === 'local' && STORAGE_KEY in changes) {
    void regroupAllPullRequestTabs();
  }
});

chrome.runtime.onMessage.addListener(
  (
    message: { type?: string; facts?: PullRequestFacts } | undefined,
    sender: { tab?: { id?: number; url?: string } },
  ) => {
    if (message?.type === 'pr-facts-detected' && sender.tab?.id !== undefined && message.facts) {
      const pullRequestUrl = parsePullRequestUrl(sender.tab.url);
      if (pullRequestUrl) {
        cacheFacts(pullRequestUrl.canonicalUrl, message.facts);
      }
      void evaluateTab(sender.tab.id, message.facts);
    }
  },
);

async function initializeSettings(): Promise<void> {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  if (!(STORAGE_KEY in stored)) {
    await chrome.storage.local.set({ [STORAGE_KEY]: createDefaultSettings() });
  }
}

async function regroupAllPullRequestTabs(): Promise<void> {
  const tabs = (await chrome.tabs.query({})) as Array<{
    id?: number;
    url?: string;
    discarded?: boolean;
  }>;

  for (const tab of tabs) {
    if (typeof tab.id === 'number') {
      await evaluateTab(tab.id);
    }
  }
}

async function evaluateTab(tabId: number, preferredFacts?: PullRequestFacts): Promise<void> {
  const tab = await getTab(tabId);
  if (!tab || typeof tab.id !== 'number') {
    return;
  }

  const pullRequestUrl = parsePullRequestUrl(tab.url);

  if (!pullRequestUrl) {
    await ungroupTabIfManaged(tab);
    return;
  }

  const settings = await loadSettings();
  const detectedFacts = preferredFacts ?? (await getPullRequestFacts(tab.id, pullRequestUrl.canonicalUrl));
  const status = detectedFacts?.status ?? null;

  if (!status) {
    return;
  }

  const context: PullRequestMatchContext = {
    ...pullRequestUrl,
    status,
    url: pullRequestUrl.canonicalUrl,
    isOpenedByMe: detectedFacts?.isOpenedByMe ?? null,
    isReviewRequested: detectedFacts?.isReviewRequested ?? null,
  };

  const targetGroup = settings.groups.find((group) => matchesGroup(group, context)) ?? null;

  if (!targetGroup) {
    await ungroupTabIfManaged(tab);
    return;
  }

  await assignTabToLogicalGroup({ id: tab.id, windowId: tab.windowId }, targetGroup);
}

async function assignTabToLogicalGroup(
  tab: { id: number; windowId: number },
  group: PullRequestGroup,
): Promise<void> {
  const bindingKey = buildBindingKey(tab.windowId, group.id);
  const bindings = await getSessionBindings();
  let browserGroupId = await getValidGroupId(bindings[bindingKey], tab.windowId);

  if (browserGroupId === null) {
    const createdGroupId = (await chrome.tabs.group({ tabIds: [tab.id] })) as number;
    browserGroupId = createdGroupId;
    bindings[bindingKey] = createdGroupId;
    await setSessionBindings(bindings);
  } else {
    await chrome.tabs.group({ groupId: browserGroupId, tabIds: [tab.id] });
  }

  if (browserGroupId === null) {
    return;
  }

  await chrome.tabGroups.update(browserGroupId, {
    title: group.name,
    color: group.color,
    collapsed: false,
  });
}

async function ungroupTabIfManaged(tab: { id?: number; groupId?: number; windowId: number }): Promise<void> {
  if (typeof tab.id !== 'number' || typeof tab.groupId !== 'number' || tab.groupId === TAB_GROUP_NONE) {
    return;
  }

  if (await isManagedBrowserGroup(tab.windowId, tab.groupId)) {
    await chrome.tabs.ungroup(tab.id);
  }
}

async function isManagedBrowserGroup(windowId: number, groupId: number): Promise<boolean> {
  const bindings = await getSessionBindings();
  return Object.entries(bindings).some(([key, value]) => key.startsWith(`${windowId}:`) && value === groupId);
}

async function loadSettings(): Promise<ExtensionSettings> {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  if (!(STORAGE_KEY in stored)) {
    return createDefaultSettings();
  }

  return normalizeStoredSettings(stored[STORAGE_KEY]);
}

async function getPullRequestFacts(tabId: number, canonicalUrl: string): Promise<PullRequestFacts | null> {
  const cached = factsCache.get(canonicalUrl);
  if (cached && Date.now() - cached.fetchedAt < FACTS_CACHE_TTL_MS) {
    return cached.facts;
  }

  const fromTab = await requestFactsFromTab(tabId);
  if (fromTab) {
    cacheFacts(canonicalUrl, fromTab);
    return fromTab;
  }

  await injectFactsCollector(tabId);

  const afterInjection = await requestFactsFromTab(tabId);
  if (afterInjection) {
    cacheFacts(canonicalUrl, afterInjection);
    return afterInjection;
  }

  const fetchedFacts = await fetchPullRequestFacts(canonicalUrl);
  if (fetchedFacts) {
    cacheFacts(canonicalUrl, fetchedFacts);
    return fetchedFacts;
  }

  return null;
}

async function fetchPullRequestFacts(canonicalUrl: string): Promise<PullRequestFacts | null> {
  const response = await fetch(canonicalUrl, {
    credentials: 'include',
    cache: 'no-store',
    redirect: 'follow',
  }).catch(() => null);

  if (!response?.ok) {
    return null;
  }

  const html = await response.text();
  const detected = extractFactsFromHtml(html);

  if (detected.status || detected.isOpenedByMe !== null || detected.isReviewRequested !== null) {
    return detected;
  }

  return null;
}

function extractFactsFromHtml(html: string): PullRequestFacts {
  const status = extractStatusFromHtml(html);
  const currentUser = extractCurrentUserLoginFromHtml(html);
  const author = extractAuthorLoginFromHtml(html);

  return {
    status,
    isOpenedByMe: currentUser && author ? currentUser.toLowerCase() === author.toLowerCase() : null,
    isReviewRequested: currentUser ? extractReviewRequestedFromHtml(html, currentUser) : null,
  };
}

function extractStatusFromHtml(html: string): PullRequestStatus | null {
  const patterns = [
    /Status:\s*(Open|Merged|Closed)/i,
    /aria-label="(Open|Merged|Closed)\s+pull request"/i,
    /"state"\s*:\s*"(OPEN|MERGED|CLOSED)"/i,
  ];

  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (!match) {
      continue;
    }

    const normalized = match[1].toLowerCase();
    if (normalized === 'open') {
      return 'open';
    }
    if (normalized === 'merged') {
      return 'merged';
    }
    if (normalized === 'closed') {
      return 'closed';
    }
  }

  return null;
}

function extractCurrentUserLoginFromHtml(html: string): string | null {
  const patterns = [
    /<meta[^>]+name="user-login"[^>]+content="([^"]+)"/i,
    /<meta[^>]+content="([^"]+)"[^>]+name="user-login"/i,
  ];

  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match?.[1]) {
      return decodeHtmlEntity(match[1]);
    }
  }

  return null;
}

function extractAuthorLoginFromHtml(html: string): string | null {
  const patterns = [
    /class="[^"]*\bauthor\b[^"]*"[^>]*>([^<]+)<\/a>\s+wants to merge/i,
    /"author"\s*:\s*\{\s*"login"\s*:\s*"([^"]+)"/i,
    /"authorLogin"\s*:\s*"([^"]+)"/i,
  ];

  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match?.[1]) {
      return decodeHtmlEntity(match[1]).trim();
    }
  }

  return null;
}

function extractReviewRequestedFromHtml(html: string, currentUser: string): boolean | null {
  if (/requested your review/i.test(html) || /awaiting review from you/i.test(html)) {
    return true;
  }

  const escapedUser = escapeRegExp(currentUser);
  const patterns = [
    new RegExp(`"reviewRequests?"[\\s\\S]{0,1600}"login"\\s*:\\s*"${escapedUser}"`, 'i'),
    new RegExp(`>\\s*Reviewers\\s*<[\\s\\S]{0,800}(?:href="/${escapedUser}"|alt="@${escapedUser}")`, 'i'),
  ];

  for (const pattern of patterns) {
    if (pattern.test(html)) {
      return true;
    }
  }

  return null;
}

function parsePullRequestUrl(url: string | undefined): PullRequestUrlInfo | null {
  if (!url) {
    return null;
  }

  try {
    const parsed = new URL(url);
    if (parsed.hostname !== 'github.com') {
      return null;
    }

    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length < 4 || segments[2] !== 'pull' || !/^\d+$/.test(segments[3])) {
      return null;
    }

    const owner = segments[0];
    const repo = segments[1];
    const number = segments[3];

    return {
      owner,
      repo,
      number,
      canonicalUrl: `${parsed.origin}/${owner}/${repo}/pull/${number}`,
      url,
    };
  } catch {
    return null;
  }
}

async function getTab(tabId: number): Promise<
  | {
      id?: number;
      url?: string;
      groupId?: number;
      windowId: number;
    }
  | null
> {
  try {
    return await chrome.tabs.get(tabId);
  } catch {
    return null;
  }
}

async function getValidGroupId(groupId: number | undefined, windowId: number): Promise<number | null> {
  if (typeof groupId !== 'number') {
    return null;
  }

  try {
    const group = await chrome.tabGroups.get(groupId);
    return group.windowId === windowId ? groupId : null;
  } catch {
    return null;
  }
}

async function getSessionBindings(): Promise<SessionGroupBindings> {
  const stored = await chrome.storage.session.get(SESSION_GROUP_BINDINGS_KEY);
  const bindings = stored[SESSION_GROUP_BINDINGS_KEY];
  return bindings && typeof bindings === 'object' ? (bindings as SessionGroupBindings) : {};
}

async function setSessionBindings(bindings: SessionGroupBindings): Promise<void> {
  await chrome.storage.session.set({ [SESSION_GROUP_BINDINGS_KEY]: bindings });
}

function buildBindingKey(windowId: number, logicalGroupId: string): string {
  return `${windowId}:${logicalGroupId}`;
}

async function requestFactsFromTab(tabId: number): Promise<PullRequestFacts | null> {
  try {
    const response = (await chrome.tabs.sendMessage(tabId, {
      type: 'collect-pr-facts',
    })) as PullRequestFacts | null | undefined;

    return response ?? null;
  } catch {
    return null;
  }
}

async function injectFactsCollector(tabId: number): Promise<void> {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js'],
    });
  } catch {
    // Ignore injection failures for tabs that are still loading or inaccessible.
  }
}

function cacheFacts(canonicalUrl: string, facts: PullRequestFacts): void {
  factsCache.set(canonicalUrl, {
    facts,
    fetchedAt: Date.now(),
  });
}

function decodeHtmlEntity(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
