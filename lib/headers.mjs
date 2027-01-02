#!/usr/bin/env node
// Prints the headers of this project's Ainoflow MCP connections: Claude Code (headersHelper) and Codex
// (http_headers_helper) run it on every connection, so the key stays in the account's private file and out of
// every configuration. Never run it where its output is shown. Until the project's configuration is in force it has
// no connection, so it exits 4 and gives no client the key (contract section 5.6).
//   ainoflow headers [label]
import { NO_CHOICE } from './client.mjs';
import { agentOf, projectLabel, requireKey, stop } from './keyfile.mjs';
import { findProject } from './project.mjs';

const label = projectLabel(process.argv[2]);
if (!findProject().configured) stop(NO_CHOICE, 4);
const stored = requireKey(label);
const agent = agentOf(stored);
const headers = { Authorization: `Bearer ${stored.key}` };
if (agent) headers['X-Agent'] = agent;
console.log(JSON.stringify(headers));
