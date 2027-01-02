// ainoflow connection list
// ainoflow connection add <name> [--label <label>] --areas <area,...|all> [--sessions <name|all>] [--untrusted]
// ainoflow connection remove <name>
// The connections of .ainoflow/config.json (contract section 6.1), so nobody edits the file by hand. A connection is
// a key (its label, the project's own by default) over some areas, for every session ("all") or for the sessions
// started with AINOFLOW_CONNECTION=<its sessions>; untrusted marks one whose session reads content from outside.
// add and remove change the file in the working tree; like every choice there, it counts once committed, and until
// then the committed connections stay in force. list shows those in force, whether this account holds each key, and
// the working tree's when they differ. A label first named here becomes one of the project's once committed.
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { usageOf } from './about.mjs';
import { print } from './client.mjs';
import { AREAS, editableConfig, normalize, saveConfig } from './config.mjs';
import { LABEL, keyFilePath, stop } from './keyfile.mjs';
import { findProject } from './project.mjs';

const view = (connection) => ({ ...connection, key: existsSync(keyFilePath(connection.label)) ? 'held' : 'missing' });

export async function run(command, args) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    label: { type: 'string' }, areas: { type: 'string' }, sessions: { type: 'string' }, untrusted: { type: 'boolean' },
  } });
  const [action, name, extra] = positionals;
  const project = findProject();
  for (const note of project.notes) console.error(`note: ${note}`);
  if (!project.label) stop(project.problem);
  const withLabel = (config) => normalize({ ...config, label: config.label ?? project.label });
  const inForce = withLabel(project.inForce ?? { version: 2 });

  if (action === 'list' && !name) {
    const shown = { configured: project.configured, connections: inForce.connections.map(view) };
    if (project.config) {
      const working = withLabel(editableConfig(project));
      if (JSON.stringify(working.connections) !== JSON.stringify(inForce.connections)) shown.working = working.connections.map(view);
    }
    print(shown);
    return 0;
  }
  if (!['add', 'remove'].includes(action) || !name || extra) stop(`Use connection list, add or remove.\n${usageOf('connection.mjs')}`);

  const config = editableConfig(project);
  config.connections ??= [{ name: 'main', areas: 'all', sessions: 'all' }];
  if (action === 'add') {
    if (config.connections.some((connection) => connection.name === name)) stop(`The project has a connection "${name}" already; remove it first to change it.`);
    if (!values.areas) stop('Give the areas of the connection: --areas <area,...> or --areas all.');
    const areas = values.areas === 'all' ? 'all' : [...new Set(values.areas.split(',').map((area) => area.trim()).filter(Boolean))];
    if (areas !== 'all' && (!areas.length || areas.some((area) => !AREAS.includes(area)))) stop(`--areas takes "all" or some of ${AREAS.join(', ')}.`);
    const label = values.label ?? project.label;
    if (!LABEL.test(label)) stop('--label takes lowercase letters, digits, ".", "_" or "-".');
    const connection = { name, ...(label !== (config.label ?? project.label) ? { label } : {}), areas, sessions: values.sessions ?? name };
    if (values.untrusted) connection.untrusted = true;
    config.connections.push(connection);
    if (!project.labels.has(label) && existsSync(keyFilePath(label))) {
      console.error(`note: this account holds a key for "${label}" already; once committed, this project uses it. Make sure it is this project's key, not another project's.`);
    }
  } else {
    const before = config.connections.length;
    config.connections = config.connections.filter((connection) => connection.name !== name);
    if (config.connections.length === before) stop(`The project has no connection "${name}".`, 3);
  }
  const file = saveConfig(project, config);
  const connections = withLabel(config).connections.map(view);
  const shared = connections.find((connection) => connection.sessions === 'all');
  print({
    written: file,
    connections,
    next: `Commit ${file}: until then the connections in force are the committed ones.${shared ? '' : ' No connection serves every session now, so a plain session reaches nothing.'}`,
  });
  return 0;
}
