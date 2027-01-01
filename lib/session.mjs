// What a command works with, found once per run: the project, its settings, the session's connection, the key of
// that connection, the agent the session acts as, and the policy in force. Nothing here prints the key.
import { keyFor } from './client.mjs';
import { areasOf, committedPolicy, connectionFor, effectivePolicy, normalize } from './config.mjs';
import { stop } from './keyfile.mjs';
import { findProject } from './project.mjs';

// What a command works with, found once: the project, its settings, the session's connection, its key, the policy.
// A project needs no .ainoflow/config.json: without one it has one connection over every area, for every session,
// on the label of its repository.
export function context(env = process.env) {
  const project = findProject();
  for (const note of project.notes) console.error(`note: ${note}`);
  if (!project.label) stop(project.problem);
  const config = normalize(project.config ? { ...project.config, label: project.label } : { version: 2, label: project.label });
  const connection = connectionFor(config, env);
  if (!project.labels.has(connection.label)) {
    stop(`The connection "${connection.name}" names the label "${connection.label}", which counts only once .ainoflow/config.json is committed. Nothing was sent.`, 2);
  }
  const stored = keyFor(connection.label, env);
  const dir = project.root;
  const { policy, ignored } = effectivePolicy(config.policy, committedPolicy(dir));
  if (ignored.length) console.error(`note: not in force until committed: ${ignored.join(', ')}`);
  return { dir, project, config, connection, label: connection.label, stored, agent: env.AINOFLOW_AGENT || stored.agentId || stored.agentName, policy, env };
}

// A command of an area runs only on a connection that holds the area.
export function needArea(ctx, area) {
  if (!areasOf(ctx.connection).includes(area)) {
    stop(`This session works on the connection "${ctx.connection.name}", which has no ${area}. Start a session on a connection that has it with AINOFLOW_CONNECTION=<name>, or add the area with the ainoflow-connect-project skill.`);
  }
}
