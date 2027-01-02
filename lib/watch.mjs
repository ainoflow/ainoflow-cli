#!/usr/bin/env node
// Waits until a message waits for this agent, then ends, so the session that started it in the background wakes up.
//   ainoflow watch [label] [--minutes 50] [--after <sequence>] [--once]
//   ainoflow watch [label] --release      this session stops being the one that listens
// One listener per agent and account, among listeners started with this script: a lock beside the key holds the
// listener's process id, and a second
// listener of the same agent is refused while that process lives and keeps the lock fresh. The listener touches
// the lock every 20 seconds, so a lock untouched for two minutes is abandoned even when its process id now
// belongs to another program. AINOFLOW_WATCH_BEAT_MS shortens the beat, for tests.
// Started in a Claude Code session, it records that session as the one asked to listen (listener.json beside the
// key), so the Stop hook (listening.mjs) keeps it reading and listening; --release ends that.
// It acknowledges nothing and prints who wrote where, never a message body and never the key.
// Exit: 0 a message waits or the time ran out, 3 nothing waits (--once), 4 another session listens, 1 an error.
import { rmSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { agentOf, apiBase, fail, listenerPath, projectLabel, requireKey, whoami, writePrivate } from './keyfile.mjs';
import { holdLock, waitEvents } from './listener.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { minutes: { type: 'string', default: '50' }, after: { type: 'string', default: '0' }, once: { type: 'boolean' }, release: { type: 'boolean' } },
});
const label = projectLabel(positionals[0]);
const stored = requireKey(label);
const agent = agentOf(stored);
if (!agent) fail('The key file names no agent. Set AINOFLOW_AGENT or claim again.');
// The service says who the agent is, so one agent named by id or by name has one lock, and output shows its name.
const me = (await whoami(stored, agent)).agent;
if (!me?.id) fail(`${agent} is not an agent of this key.`);
const shown = me.name ?? me.id;

if (values.release) {
  rmSync(listenerPath(label, me.id), { force: true });
  console.log(`No session is kept listening as ${shown} any more. A listener that still runs ends at its next message or after its time.`);
  process.exit(0);
}

if (!values.once) {
  holdLock(label, me.id, shown);
  const session = process.env.CLAUDE_CODE_SESSION_ID;
  if (session) writePrivate(listenerPath(label, me.id), `${JSON.stringify({ session, agentId: me.id, agent: shown })}\n`);
  else if (process.env.CLAUDECODE) console.error('note: this Claude Code passes no session id to commands, so no Stop hook keeps this session listening: start the listener again yourself after each wake.');
}

const base = apiBase();
const after = Number(values.after);
const until = Date.now() + Number(values.minutes) * 60_000;
const headers = { Authorization: `Bearer ${stored.key}`, 'X-Agent': me.id };
do {
  const wait = values.once ? 0 : Math.max(0, Math.min(30, Math.floor((until - Date.now()) / 1000)));
  // What may pass is tried again until the time runs out (contract section 5.2); only a refusal ends the listener.
  const found = await waitEvents({ base, headers, wait, until: values.once ? Date.now() + 120_000 : until });
  if (found === null) break;
  const items = found.filter((item) => item.sequence > after);
  if (items.length) {
    console.log(`${items.length} message(s) wait for ${shown}. The session asked to listen reads them with ainoflow read and acknowledges with ainoflow ack; any other session looks with ainoflow history.`);
    for (const item of items) {
      const where = item.channelName ? `"${item.channelName}"` : `channel ${item.channelId}`;
      console.log(`- sequence ${item.sequence}: ${where} #${item.number} from ${item.fromOwner ? 'THE OWNER' : item.from}`);
    }
    process.exit(0);
  }
} while (!values.once && Date.now() < until);

console.log(`No message arrived for ${shown}. Start the listener again to keep listening.`);
process.exit(values.once ? 3 : 0);
