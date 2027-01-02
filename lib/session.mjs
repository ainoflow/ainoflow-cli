// What a command works with, found once per run: the project, its settings, the session's connection, the key of
// that connection, the agent the session acts as, and the policy in force. Nothing here prints the key.
import { NO_CHOICE, keyFor } from './client.mjs';
import { areasOf, committedPolicy, connectionFor, effectivePolicy, normalize } from './config.mjs';
import { stop } from './keyfile.mjs';
import { findProject } from './project.mjs';

// What a command works with, found once: the project, its settings, the session's connection, its key, the policy.
// The connections are those of the configuration in force: in Git the committed .ainoflow/config.json, outside Git
// the file. Until there is one, the label's key is used by commands that change nothing, and mayChange is false, so
// every other command stops with exit 4 (contract section 5.6). A tightening of the policy counts at once.
export function context(env = process.env) {
  const project = findProject();
  for (const note of project.notes) console.error(`note: ${note}`);
  if (!project.label) stop(project.problem);
  const config = normalize(project.inForce ? { ...project.inForce, label: project.label } : { version: 2, label: project.label });
  const working = project.config ? normalize({ ...project.config, label: project.label }) : config;
  if (project.configured && JSON.stringify(working.connections) !== JSON.stringify(config.connections)) {
    console.error('note: the connections in .ainoflow/config.json differ from the committed ones, which stay in force until it is committed');
  }
  const connection = connectionFor(config, env);
  if (!project.labels.has(connection.label)) {
    stop(`The connection "${connection.name}" names the label "${connection.label}", which counts only once .ainoflow/config.json is committed. Nothing was sent.`, 2);
  }
  const stored = keyFor(connection.label, env);
  const dir = project.root;
  const { policy, ignored } = effectivePolicy(working.policy, committedPolicy(dir));
  if (ignored.length) console.error(`note: not in force until committed: ${ignored.join(', ')}`);
  return { dir, project, config, connection, label: connection.label, stored, agent: env.AINOFLOW_AGENT || stored.agentId || stored.agentName, policy, mayChange: project.configured, env };
}

// A command that sends, writes, deletes, creates or moves the queue stops here before it reads or checks anything,
// while the project has no configuration in force. The REST client refuses the same calls on its own.
export function needChoice(ctx) {
  if (!ctx.mayChange) stop(NO_CHOICE, 4);
}

// A command of an area runs only on a connection that holds the area.
export function needArea(ctx, area) {
  if (!areasOf(ctx.connection).includes(area)) {
    stop(`This session works on the connection "${ctx.connection.name}", which has no ${area}. Start a session on a connection that has it with AINOFLOW_CONNECTION=<name>, or add a connection with it: ainoflow connection add <name> --areas <area>, then commit .ainoflow/config.json.`);
  }
}
