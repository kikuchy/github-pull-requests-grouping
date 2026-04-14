import {
  BOOLEAN_CONDITIONS,
  BOOLEAN_CONDITION_LABELS,
  COLOR_LABELS,
  COLOR_SWATCH_HEX_DARK,
  COLOR_SWATCH_HEX_LIGHT,
  GROUP_COLORS,
  PULL_REQUEST_STATUSES,
  STATUS_LABELS,
  STORAGE_KEY,
  type BooleanCondition,
  createBlankGroup,
  createDefaultSettings,
  normalizeStoredSettings,
  sanitizeEditableSettings,
  type ExtensionSettings,
  type PullRequestGroup,
  type PullRequestStatus,
  type TabGroupColor,
} from './shared.js';

let state: ExtensionSettings = createDefaultSettings();
let draggedGroupId: string | null = null;
let dropTargetGroupId: string | null = null;
let dropPlacement: 'before' | 'after' = 'after';
let statusResetTimer: number | null = null;

const groupsList = queryOrThrow('#groups-list');
const addGroupButton = queryOrThrow('#add-group');
const restoreDefaultsButton = queryOrThrow('#restore-defaults');
const statusMessage = queryOrThrow('#status-message');

void initialize();

addGroupButton.addEventListener('click', () => {
  state.groups.push(createBlankGroup());
  render();
  void persistState('Added a new rule.', true);
});

restoreDefaultsButton.addEventListener('click', () => {
  state = createDefaultSettings();
  render();
  void persistState('Restored default settings.', true);
});

groupsList.addEventListener('input', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement)) {
    return;
  }

  const group = findGroupFromNode(target);
  if (!group) {
    return;
  }

  const field = target.dataset.field;
  let didUpdate = false;
  if (field === 'name') {
    group.name = target.value;
    didUpdate = true;
  } else if (field === 'org') {
    group.condition.org = target.value;
    didUpdate = true;
  } else if (field === 'repo') {
    group.condition.repo = target.value;
    didUpdate = true;
  } else if (field === 'status' && target instanceof HTMLInputElement) {
    const nextStatuses = updateStatuses(group.condition.statuses, target.value as PullRequestStatus, target.checked);
    group.condition.statuses = nextStatuses;
    didUpdate = true;
    if (!target.checked && nextStatuses.length === PULL_REQUEST_STATUSES.length) {
      render();
    }
  }

  if (didUpdate) {
    void persistState('Saved.', false);
  }
});

groupsList.addEventListener('change', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement)) {
    return;
  }

  const group = findGroupFromNode(target);
  if (!group) {
    return;
  }

  const field = target.dataset.field;
  if (field === 'color' && target instanceof HTMLInputElement && isTabGroupColor(target.value)) {
    group.color = target.value;
  } else if (field === 'openedByMe' && isBooleanCondition(target.value)) {
    group.condition.openedByMe = target.value;
  } else if (field === 'reviewRequested' && isBooleanCondition(target.value)) {
    group.condition.reviewRequested = target.value;
  } else {
    return;
  }

  void persistState('Saved.', false);
});

groupsList.addEventListener('click', (event) => {
  const target = event.target;
  if (!(target instanceof Element)) {
    return;
  }

  const deleteButton = target.closest<HTMLButtonElement>('[data-action="delete-group"]');
  if (!deleteButton) {
    return;
  }

  const group = findGroupFromNode(deleteButton);
  if (!group) {
    return;
  }

  state.groups = state.groups.filter((entry) => entry.id !== group.id);
  render();
  void persistState('Deleted the rule.', true);
});

groupsList.addEventListener('dragstart', (event) => {
  const dragEvent = event as DragEvent;
  const target = event.target;
  if (!(target instanceof HTMLElement)) {
    return;
  }

  const handle = target.closest<HTMLElement>('[data-drag-handle]');
  if (!handle) {
    return;
  }

  const item = handle.closest<HTMLLIElement>('.group-card');
  if (!item?.dataset.groupId) {
    return;
  }

  draggedGroupId = item.dataset.groupId;
  item.classList.add('is-dragging');

  if (dragEvent.dataTransfer) {
    dragEvent.dataTransfer.effectAllowed = 'move';
    dragEvent.dataTransfer.setData('text/plain', draggedGroupId);
    const itemBounds = item.getBoundingClientRect();
    const handleBounds = handle.getBoundingClientRect();
    dragEvent.dataTransfer.setDragImage(
      item,
      handleBounds.left - itemBounds.left + handleBounds.width / 2,
      handleBounds.top - itemBounds.top + handleBounds.height / 2,
    );
  }
});

groupsList.addEventListener('dragover', (event) => {
  const dragEvent = event as DragEvent;
  event.preventDefault();

  const target = event.target;
  if (!(target instanceof HTMLElement)) {
    return;
  }

  const item = target.closest<HTMLLIElement>('.group-card');
  if (!item?.dataset.groupId || item.dataset.groupId === draggedGroupId) {
    return;
  }

  dropTargetGroupId = item.dataset.groupId;
  const bounds = item.getBoundingClientRect();
  dropPlacement = dragEvent.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after';
  renderDropState();
});

groupsList.addEventListener('drop', (event) => {
  event.preventDefault();
  if (!draggedGroupId || !dropTargetGroupId || draggedGroupId === dropTargetGroupId) {
    clearDragState();
    return;
  }

  reorderGroups(draggedGroupId, dropTargetGroupId, dropPlacement);
  clearDragState();
  render();
  void persistState('Updated rule priority.', true);
});

groupsList.addEventListener('dragend', () => {
  clearDragState();
});

async function initialize(): Promise<void> {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  if (STORAGE_KEY in stored) {
    const normalized = normalizeStoredSettings(stored[STORAGE_KEY]);
    state = normalized.groups.length > 0 ? normalized : { groups: [] };
  } else {
    state = createDefaultSettings();
  }

  render();
}

function render(): void {
  groupsList.innerHTML = '';

  if (state.groups.length === 0) {
    const emptyState = document.createElement('li');
    emptyState.className = 'empty-state';
    emptyState.textContent = 'No rules yet. Use Add Group to create one.';
    groupsList.append(emptyState);
    return;
  }

  for (const [index, group] of state.groups.entries()) {
    groupsList.append(createGroupCard(group, index));
  }

  renderDropState();
}

function createGroupCard(group: PullRequestGroup, index: number): HTMLLIElement {
  const item = document.createElement('li');
  item.className = 'group-card';
  item.dataset.groupId = group.id;

  item.innerHTML = `
    <div class="card-header">
      <div class="card-header-main">
        <div class="drag-handle" draggable="true" data-drag-handle="true" title="Drag to reorder" aria-label="Drag to reorder"></div>
        <span class="priority-index">${index + 1}</span>
        <div class="title-block">
          <input class="group-name-input" data-field="name" type="text" value="${escapeHtml(group.name)}" placeholder="Group Name" aria-label="Group Name">
        </div>
      </div>
      <div class="card-actions">
        <div class="color-picker" role="radiogroup" aria-label="Color">
          ${GROUP_COLORS.map((color) => renderColorOption(group.id, group.color, color)).join('')}
        </div>
        <button type="button" class="delete-button icon-button" data-action="delete-group" aria-label="Delete rule" title="Delete rule">
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d="M7.5 3.5h5l.5 1.5h3v1.5H4V5h3zm-.5 5h1.5v6H7zm4.5 0H13v6h-1.5zm-7 10V7.5h11V18.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z"></path>
          </svg>
        </button>
      </div>
    </div>
    <div class="card-body">
      <div class="card-grid">
        <label class="field">
          <span class="field-label">Org</span>
          <input data-field="org" type="text" value="${escapeHtml(group.condition.org)}" placeholder="*">
        </label>
        <label class="field">
          <span class="field-label">Repository</span>
          <input data-field="repo" type="text" value="${escapeHtml(group.condition.repo)}" placeholder="*">
        </label>
        <label class="field">
          <span class="field-label">Opened By Me</span>
          <select data-field="openedByMe">
            ${renderBooleanConditionOptions(group.condition.openedByMe, 'openedByMe')}
          </select>
        </label>
        <label class="field">
          <span class="field-label">Review Requested</span>
          <select data-field="reviewRequested">
            ${renderBooleanConditionOptions(group.condition.reviewRequested, 'reviewRequested')}
          </select>
        </label>
      </div>
      <fieldset class="status-fieldset">
        <legend>Status</legend>
        <div class="status-options">
          ${PULL_REQUEST_STATUSES.map((status) => {
            const checked = group.condition.statuses.includes(status) ? ' checked' : '';
            return `
              <label class="status-option">
                <input data-field="status" type="checkbox" value="${status}"${checked}>
                <span>${STATUS_LABELS[status]}</span>
              </label>
            `;
          }).join('')}
        </div>
      </fieldset>
    </div>
  `;

  return item;
}

function findGroupFromNode(node: Element): PullRequestGroup | null {
  const item = node.closest<HTMLElement>('[data-group-id]');
  const groupId = item?.dataset.groupId;
  if (!groupId) {
    return null;
  }

  return state.groups.find((group) => group.id === groupId) ?? null;
}

function reorderGroups(groupId: string, targetGroupId: string, placement: 'before' | 'after'): void {
  const currentIndex = state.groups.findIndex((group) => group.id === groupId);
  const targetIndex = state.groups.findIndex((group) => group.id === targetGroupId);

  if (currentIndex === -1 || targetIndex === -1) {
    return;
  }

  const [movedGroup] = state.groups.splice(currentIndex, 1);
  const insertionIndex = state.groups.findIndex((group) => group.id === targetGroupId);
  const offset = placement === 'after' ? 1 : 0;
  state.groups.splice(insertionIndex + offset, 0, movedGroup);
}

function renderDropState(): void {
  const cards = Array.from(groupsList.querySelectorAll<HTMLLIElement>('.group-card'));
  for (const card of cards) {
    card.classList.remove('drop-before', 'drop-after', 'is-dragging');
    if (card.dataset.groupId === draggedGroupId) {
      card.classList.add('is-dragging');
    }
    if (card.dataset.groupId === dropTargetGroupId) {
      card.classList.add(dropPlacement === 'before' ? 'drop-before' : 'drop-after');
    }
  }
}

function clearDragState(): void {
  draggedGroupId = null;
  dropTargetGroupId = null;
  dropPlacement = 'after';
  renderDropState();
}

function updateStatuses(
  currentStatuses: PullRequestStatus[],
  status: PullRequestStatus,
  isChecked: boolean,
): PullRequestStatus[] {
  if (isChecked) {
    return currentStatuses.includes(status) ? currentStatuses : [...currentStatuses, status];
  }

  const remaining = currentStatuses.filter((entry) => entry !== status);
  return remaining.length > 0 ? remaining : [...PULL_REQUEST_STATUSES];
}

function setStatus(message: string): void {
  statusMessage.textContent = message;

  if (statusResetTimer !== null) {
    window.clearTimeout(statusResetTimer);
  }

  statusResetTimer = window.setTimeout(() => {
    statusMessage.textContent = '';
    statusResetTimer = null;
  }, 1800);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function isTabGroupColor(value: string): value is TabGroupColor {
  return GROUP_COLORS.includes(value as TabGroupColor);
}

function isBooleanCondition(value: string): value is BooleanCondition {
  return BOOLEAN_CONDITIONS.includes(value as BooleanCondition);
}

function renderBooleanConditionOptions(selected: BooleanCondition, field: 'openedByMe' | 'reviewRequested'): string {
  const labels =
    field === 'openedByMe'
      ? {
          any: 'Any',
          yes: 'Opened by me only',
          no: 'Not opened by me',
        }
      : {
          any: 'Any',
          yes: 'Requested from me',
          no: 'Not requested from me',
        };

  return BOOLEAN_CONDITIONS.map(
    (condition) =>
      `<option value="${condition}"${selected === condition ? ' selected' : ''}>${labels[condition] ?? BOOLEAN_CONDITION_LABELS[condition]}</option>`,
  ).join('');
}

function renderColorOption(groupId: string, selected: TabGroupColor, color: TabGroupColor): string {
  const checked = selected === color ? ' checked' : '';

  return `
    <label class="color-option" title="${COLOR_LABELS[color]}">
      <input data-field="color" type="radio" name="color-${groupId}" value="${color}"${checked} aria-label="${COLOR_LABELS[color]}">
      <span class="color-swatch" style="--swatch-color-light: ${COLOR_SWATCH_HEX_LIGHT[color]}; --swatch-color-dark: ${COLOR_SWATCH_HEX_DARK[color]};"></span>
    </label>
  `;
}

async function persistState(message: string, replaceState: boolean): Promise<void> {
  const sanitized = sanitizeEditableSettings(state);
  await chrome.storage.local.set({ [STORAGE_KEY]: sanitized });
  if (replaceState) {
    state = sanitized;
  }
  setStatus(message);
}

function queryOrThrow<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) {
    throw new Error(`Missing required element: ${selector}`);
  }

  return element;
}
