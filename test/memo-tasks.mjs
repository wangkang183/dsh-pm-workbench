import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import React from 'react';
import TestRenderer from 'react-test-renderer';

const { act } = React;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let api = null;
let mod = null;
globalThis.window = {
  __ModuleLoader__: { load: (module) => { mod = module; } },
  __PM_WORKBENCH_HOOK__: (value) => { api = value; },
};
vm.runInThisContext(fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8'), { filename: 'client.js' });
mod.factory((id) => {
  if (id === 'react') return React;
  throw new Error(`unexpected client dependency: ${id}`);
});

const now = new Date(2026, 11, 27, 10, 0, 0);
const projects = [
  api.normalizeProject({
    id: 'p1', name: '发布计划', tasks: [
      { id: 't1', title: '联调支付', owner: '小王', role: '前端', dueDate: '2026-12-27', progress: 40, createdAt: '2026-12-20T08:00:00.000Z' },
      { id: 't2', title: '回归测试', owner: '我', role: '测试', dueDate: '2026-12-28', progress: 100, createdAt: '2026-12-20T08:00:00.000Z', updatedAt: '2026-12-26T08:00:00.000Z' },
      { id: 't3', title: '版本复盘', owner: '小李', dueDate: '2027-01-05', progress: 0, createdAt: '2026-12-21T08:00:00.000Z' },
    ],
  }),
  api.normalizeProject({
    id: 'p2', name: '增长专项', tasks: [
      { id: 't4', title: '整理素材', owner: '小赵', role: '设计', dueDate: null, progress: 0, createdAt: '2026-12-22T08:00:00.000Z' },
    ],
  }),
];
const memos = [api.normalizeMemo({ id: 'm1', text: '给客户回复', dueDate: '2026-12-27' })];

const entries = api.projectTaskEntries(projects);
assert.equal(entries.length, 4);
assert.equal(entries[0].kind, 'task');
assert.equal(entries[0].id, 'task:p1:t1');
assert.equal(entries[0].projectName, '发布计划');
assert.equal(entries[0].owner, '小王');
assert.equal(entries[0].role, '前端');
assert.equal(entries[0].progress, 40);
assert.equal(entries[0].done, false);
assert.equal(entries.find((entry) => entry.taskId === 't2').done, true);
assert.deepEqual(api.filterMemos(entries, 'today', now).map((entry) => entry.taskId), ['t1']);
assert.deepEqual(api.filterMemos(entries, 'open', now).map((entry) => entry.taskId), ['t1', 't3', 't4']);
assert.deepEqual(api.filterMemos(entries, 'important', now), [], 'tagless project tasks are not marked important');

function textContent(node) {
  if (!node) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textContent).join(' ');
  return textContent(node.children);
}

const noop = () => {};
const viewProps = (patch = {}) => ({
  now,
  memos,
  projects,
  filter: 'all',
  editingId: null,
  highlightId: null,
  tagOptions: ['重要', '项目'],
  onSend: noop,
  onFilter: noop,
  onToggle: noop,
  onEdit: noop,
  onCancelEdit: noop,
  onSave: noop,
  onDelete: noop,
  onPin: noop,
  onCreateProject: noop,
  onOpenProject: noop,
  onOpenTask: noop,
  onToggleTask: noop,
  ...patch,
});

let opened = null;
let toggled = null;
let renderer = null;
await act(async () => {
  renderer = TestRenderer.create(React.createElement(api.components.MemosView, viewProps({
    onOpenTask: (projectId, taskId) => { opened = [projectId, taskId]; },
    onToggleTask: (entry) => { toggled = entry; },
  })));
});
let renderedText = textContent(renderer.toJSON());
assert.ok(renderedText.includes('给客户回复'), 'ordinary memos still render');
for (const title of ['联调支付', '版本复盘', '整理素材']) assert.ok(renderedText.includes(title), `project task renders in memo tab: ${title}`);
assert.ok(!renderedText.includes('回归测试'), 'completed task starts collapsed');
for (const text of ['发布计划', '增长专项', '小王 · 前端', '小李', '小赵 · 设计', '40%']) {
  assert.ok(renderedText.includes(text), `project task includes context: ${text}`);
}

const openButtons = renderer.root.findAll((node) => node.type === 'button' && node.props.className === 'pmw-task-open');
assert.equal(openButtons.length, 3);
await act(async () => { openButtons[0].props.onClick(); });
assert.deepEqual(opened, ['p1', 't1'], 'opening a task keeps the memo-tab context and opens that task');

const firstCard = renderer.root.find((node) => node.type === 'div' && node.props['data-task-id'] === 't1');
const checkButton = firstCard.find((node) => node.type === 'button' && node.props.className.includes('pmw-check'));
await act(async () => {
  checkButton.props.onClick({ stopPropagation() {} });
});
assert.equal(toggled.taskId, 't1');
assert.equal(toggled.projectId, 'p1');
assert.equal(toggled.kind, 'task');
assert.deepEqual(opened, ['p1', 't1'], 'the completion checkbox does not also open the task sheet');

const doneHeader = renderer.root.find((node) => node.type === 'div' && node.props.role === 'button' && node.props['aria-expanded'] === false);
await act(async () => { doneHeader.props.onClick(); });
renderedText = textContent(renderer.toJSON());
assert.ok(renderedText.includes('回归测试'), 'expanding Done reveals completed project tasks');
assert.ok(renderedText.includes('100%'));
await act(async () => { renderer.unmount(); });

await act(async () => {
  renderer = TestRenderer.create(React.createElement(api.components.MemosView, viewProps({ filter: 'today' })));
});
renderedText = textContent(renderer.toJSON());
assert.ok(renderedText.includes('联调支付'));
assert.ok(renderedText.includes('给客户回复'));
assert.ok(!renderedText.includes('版本复盘'));
assert.ok(!renderedText.includes('整理素材'));
await act(async () => { renderer.unmount(); });

await act(async () => {
  renderer = TestRenderer.create(React.createElement(api.components.MemosView, viewProps({ memos: [], filter: 'important' })));
});
renderedText = textContent(renderer.toJSON());
assert.ok(renderedText.includes('当前筛选下没有内容'), 'tagless project tasks do not bypass the Important filter');
assert.ok(!renderedText.includes('联调支付'));
await act(async () => { renderer.unmount(); });

await act(async () => {
  renderer = TestRenderer.create(React.createElement(api.components.MemosView, viewProps({ memos: [], filter: 'open' })));
});
renderedText = textContent(renderer.toJSON());
assert.ok(renderedText.includes('联调支付'));
assert.ok(renderedText.includes('版本复盘'));
assert.ok(renderedText.includes('整理素材'));
assert.ok(!renderedText.includes('回归测试'), 'Open filter hides completed tasks');
await act(async () => { renderer.unmount(); });

console.log('memo-tasks tests: ok');
