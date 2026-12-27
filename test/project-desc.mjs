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
    id: 'p1', name: '发布计划', startDate: '2026-12-20', dueDate: '2026-12-31',
    description: '第一行：发布范围说明。\n第二行：上线前需要确认的回滚与验收事项。',
    tasks: [{ id: 't1', title: '联调支付', startDate: '2026-12-25', dueDate: '2026-12-28', progress: 40 }],
  }),
  api.normalizeProject({
    id: 'p2', name: '增长专项', description: '增长专项的详细背景。', tasks: [],
  }),
  api.normalizeProject({ id: 'p3', name: '无描述项目', tasks: [] }),
];

const noop = () => {};
const props = (selectedId) => ({
  now,
  projects,
  selectedId,
  knowledge: { folders: [] },
  onSelect: noop,
  onEditProject: noop,
  onAddTask: noop,
  onEditTask: noop,
  onReorderTasks: noop,
  onRepairDependencies: noop,
  onOpenKnowledge: noop,
});

function textContent(node) {
  if (!node) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textContent).join(' ');
  return textContent(node.children);
}

function toggle(renderer) {
  return renderer.root.find((node) => node.type === 'button' && node.props.className === 'pmw-project-desc-toggle');
}

let renderer = null;
await act(async () => {
  renderer = TestRenderer.create(React.createElement(api.components.ProjectsView, props('p1')));
});
assert.equal(toggle(renderer).props['aria-expanded'], true, 'description is expanded by default');
assert.ok(textContent(renderer.toJSON()).includes('第一行：发布范围说明。'));
assert.ok(textContent(renderer.toJSON()).includes('第二行：上线前需要确认的回滚与验收事项。'));

await act(async () => { toggle(renderer).props.onClick(); });
assert.equal(toggle(renderer).props['aria-expanded'], false);
assert.ok(!textContent(renderer.toJSON()).includes('第一行：发布范围说明。'), 'collapsing removes the description from the project card');
assert.equal(renderer.root.findAll((node) => node.props.className === 'pmw-project-desc').length, 0);

await act(async () => {
  renderer.update(React.createElement(api.components.ProjectsView, props('p2')));
});
assert.ok(textContent(renderer.toJSON()).includes('增长专项的详细背景。'), 'another project keeps its own default expanded state');
assert.equal(toggle(renderer).props['aria-expanded'], true);

await act(async () => { toggle(renderer).props.onClick(); });
assert.ok(!textContent(renderer.toJSON()).includes('增长专项的详细背景。'));

await act(async () => {
  renderer.update(React.createElement(api.components.ProjectsView, props('p1')));
});
assert.equal(toggle(renderer).props['aria-expanded'], false, 'collapsed state is remembered per project');
assert.ok(!textContent(renderer.toJSON()).includes('第一行：发布范围说明。'));

await act(async () => { toggle(renderer).props.onClick(); });
assert.equal(toggle(renderer).props['aria-expanded'], true);
assert.ok(textContent(renderer.toJSON()).includes('第一行：发布范围说明。'), 'expanding restores the full multiline description');

await act(async () => {
  renderer.update(React.createElement(api.components.ProjectsView, props('p3')));
});
assert.equal(renderer.root.findAll((node) => node.props.className === 'pmw-project-desc-toggle').length, 0, 'projects without a description have no empty toggle');

await act(async () => { renderer.unmount(); });
console.log('project-desc tests: ok');
