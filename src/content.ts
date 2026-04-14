type PullRequestStatus = 'open' | 'merged' | 'closed';
type PullRequestFacts = {
  status: PullRequestStatus | null;
  isOpenedByMe: boolean | null;
  isReviewRequested: boolean | null;
};

type WindowWithFlag = Window & {
  __githubPullRequestGroupingInitialized?: boolean;
};

const runtimeWindow = window as WindowWithFlag;

if (!runtimeWindow.__githubPullRequestGroupingInitialized) {
  runtimeWindow.__githubPullRequestGroupingInitialized = true;
  initialize();
}

function initialize(): void {
  let lastSignature = '';

  const observer = new MutationObserver(() => {
    announceFacts();
  });

  announceFacts();
  window.setTimeout(announceFacts, 500);
  window.setTimeout(announceFacts, 1_500);
  window.setTimeout(announceFacts, 3_000);

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['aria-label', 'title'],
  });

  chrome.runtime.onMessage.addListener(
    (
      message: { type?: string } | undefined,
      _sender: unknown,
      sendResponse: (response?: PullRequestFacts) => void,
    ) => {
      if (message?.type === 'collect-pr-facts') {
        sendResponse(collectFacts());
      }
    },
  );

  window.setTimeout(() => {
    observer.disconnect();
  }, 15_000);

  function announceFacts(): void {
    const facts = collectFacts();
    const nextSignature = JSON.stringify(facts);
    if (nextSignature === lastSignature) {
      return;
    }

    lastSignature = nextSignature;
    void chrome.runtime.sendMessage({
      type: 'pr-facts-detected',
      facts,
    });
  }
}

function collectFacts(): PullRequestFacts {
  const status = detectStatusFromPage();
  const currentUser = detectCurrentUserLogin();
  const authorLogin = detectAuthorLogin();

  return {
    status,
    isOpenedByMe: currentUser && authorLogin ? currentUser.toLowerCase() === authorLogin.toLowerCase() : null,
    isReviewRequested: detectReviewRequested(currentUser),
  };
}

function parseStatusLabel(value: string | null | undefined): PullRequestStatus | null {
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

function detectStatusFromPage(): PullRequestStatus | null {
  const selectorList = [
    '[data-testid="issue-state"]',
    '[aria-label^="Status:"]',
    '[title^="Status:"]',
    '.gh-header-meta .State',
    '.State',
  ];

  for (const selector of selectorList) {
    const nodes = Array.from(document.querySelectorAll<HTMLElement>(selector));
    for (const node of nodes) {
      const status = parseStatusLabel(
        node.getAttribute('aria-label') ?? node.getAttribute('title') ?? node.textContent,
      );
      if (status) {
        return status;
      }
    }
  }

  return null;
}

function detectCurrentUserLogin(): string | null {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="user-login"]');
  const login = meta?.content.trim();
  return login ? login : null;
}

function detectAuthorLogin(): string | null {
  const selectorList = [
    '.gh-header-meta .author',
    '[data-testid="issue-header"] .author',
    '.timeline-comment-header .author',
  ];

  for (const selector of selectorList) {
    const login = document.querySelector<HTMLElement>(selector)?.textContent?.trim();
    if (login) {
      return login.replace(/^@/, '');
    }
  }

  return null;
}

function detectReviewRequested(currentUser: string | null): boolean | null {
  if (!currentUser) {
    return null;
  }

  const reviewersSection = findReviewersSection();
  if (reviewersSection) {
    const reviewerLogins = extractLoginsFromElement(reviewersSection);
    return reviewerLogins.includes(currentUser.toLowerCase());
  }

  const pageText = document.body.innerText.toLowerCase();
  if (pageText.includes('requested your review') || pageText.includes('awaiting review from you')) {
    return true;
  }

  return null;
}

function findReviewersSection(): HTMLElement | null {
  const candidates = Array.from(
    document.querySelectorAll<HTMLElement>(
      '[data-testid="pull-request-reviewers"], .js-issue-sidebar-form .discussion-sidebar-item, aside section',
    ),
  );

  for (const candidate of candidates) {
    const labelText = [
      candidate.getAttribute('aria-label'),
      candidate.querySelector('h2, h3, [role="heading"]')?.textContent,
      candidate.querySelector('.discussion-sidebar-heading')?.textContent,
    ]
      .filter((value): value is string => Boolean(value))
      .join(' ')
      .toLowerCase();

    if (labelText.includes('reviewer')) {
      return candidate;
    }
  }

  return null;
}

function extractLoginsFromElement(root: ParentNode): string[] {
  const logins = new Set<string>();

  for (const anchor of root.querySelectorAll<HTMLAnchorElement>('a[data-hovercard-type="user"][href^="/"], a[href^="/"]')) {
    const href = anchor.getAttribute('href') ?? '';
    const match = href.match(/^\/([^/]+)$/);
    if (match?.[1]) {
      logins.add(match[1].toLowerCase());
    }
  }

  for (const image of root.querySelectorAll<HTMLImageElement>('img[alt^="@"]')) {
    const login = image.alt.slice(1).trim().toLowerCase();
    if (login) {
      logins.add(login);
    }
  }

  return [...logins];
}
