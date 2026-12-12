// Regression tests for the 2026-12-12 review: MCP1 (the `call` tool dropped its top-level `place`),
// MCP2 (a connection's stored `scope` was never enforced by the package) and MCP3 (no declared
// layers, or a dropped connection layer, granted everything). Each has a positive control.
//
// The host's `accountOf` refuses with a 403, so a call that passes every decision ends as
// `refused-by-app` at the run: that is the "reached the run" signal, without depending on what
// runs inside the delegated context.
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { LinkedStorage } from '@_linked/core/utils/LinkedStorage';
import { InMemoryDataset } from '@_linked/core/memory/InMemoryDataset';
import { ServerCallError } from '@_linked/server-utils/utils/ServerCallError';
import { readDeclarations, KIND, CONNECTION_LAYER } from '../src/declarations';
import { evaluate, effective } from '../src/evaluate';
import { createMcpHandler, issueConnection, connectionByKey, noteActed, type McpHost, type McpCall } from '../src/backend/index';
import { appTurtle, APP, NOTE } from './fixtures/shapes';
import '../src/shapes/index';

const vocabulary = readFileSync(new URL('../../mcp-ont/src/data/mcp.ttl', import.meta.url), 'utf8');
const declarations = readDeclarations({ vocabulary, declared: [{ name: 'app', turtle: appTurtle }] });
const WORKSPACE = APP + 'workspace';
const ALL = ['read-notes', 'write-notes', 'delete-notes', 'archive'].map((c) => APP + c);
const ARCHIVE = NOTE + '#archive';

const grantCalls: (McpCall | undefined)[] = [];
const ran: unknown[] = [];
const hostWith = (extra: Partial<McpHost>): McpHost => ({
  declarations,
  grantsFor: async (_c, call) => {
    grantCalls.push(call);
    return { [WORKSPACE]: new Set(ALL) };
  },
  accountOf: async () => {
    throw new ServerCallError(403, 'stop at the run');
  },
  callables: [{ id: ARCHIVE, title: 'Archive a note', description: 'Move a note out of sight.', run: async (input) => ran.push(input) }],
  ...extra,
});

const servers: any[] = [];
async function endpoint(host: McpHost) {
  const app = express();
  app.use(express.json());
  app.all('/mcp', createMcpHandler(host, { connections: { byKey: connectionByKey, noteActed: (id) => noteActed(id) } }));
  const server: any = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
}
afterAll(() => servers.forEach((s) => s.close()));
beforeEach(() => {
  LinkedStorage.setDefaultDataset(new InMemoryDataset() as any);
  grantCalls.length = 0;
  ran.length = 0;
});

async function connect(base: string, scope: string[]) {
  const { key } = await issueConnection(
    { person: 'https://example.org/person/ada', agentName: 'Notes agent', scope, grants: ALL },
    { dataRoot: 'https://example.org/data/' }
  );
  const client = new Client({ name: 'review-agent', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(base), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  return client;
}
const reasonOf = (result: any) => result.structuredContent?.reason;

describe('MCP1: the call tool keeps its top-level place', () => {
  const placed = hostWith({ placeInput: { schema: { type: 'string' }, required: true } });

  it('a call with place at the top level (as the tool schema asks) is decided in that place', async () => {
    const client = await connect(await endpoint(placed), []);
    const result: any = await client.callTool({ name: 'call', arguments: { callable: ARCHIVE, input: { note: 'n1' }, place: 'garden' } });
    expect(reasonOf(result)).toBe('refused-by-app'); // passed every decision, stopped at the run
    expect(grantCalls.at(-1)).toMatchObject({ tool: 'call', input: { callable: ARCHIVE, note: 'n1', place: 'garden' } });
  });

  it('a place smuggled inside the callable input is not where the call works', async () => {
    const client = await connect(await endpoint(placed), []);
    const result: any = await client.callTool({ name: 'call', arguments: { callable: ARCHIVE, input: { place: 'garden' } } });
    expect(reasonOf(result)).toBe('bad-input');
    expect(ran).toEqual([]);
    // Positive control: with both, the top-level place wins for the decision.
    const both: any = await client.callTool({ name: 'call', arguments: { callable: ARCHIVE, input: { place: 'elsewhere' }, place: 'garden' } });
    expect(reasonOf(both)).toBe('refused-by-app');
    expect(grantCalls.at(-1)?.input.place).toBe('garden');
  });
});

describe('MCP2: the package holds every call to the connection scope', () => {
  const placed = hostWith({ placeInput: { schema: { type: 'string' } } });

  it('refuses a place outside a scoped connection, with no inScope from the host', async () => {
    const client = await connect(await endpoint(placed), ['garden']);
    const read: any = await client.callTool({ name: 'read', arguments: { query: { v: 1, shape: NOTE, fields: [] }, place: 'elsewhere' } });
    expect(reasonOf(read)).toBe('out-of-scope');
    const call: any = await client.callTool({ name: 'call', arguments: { callable: ARCHIVE, place: 'elsewhere' } });
    expect(reasonOf(call)).toBe('out-of-scope');
    const shapes: any = await client.callTool({ name: 'shapes', arguments: { place: 'elsewhere' } });
    expect(reasonOf(shapes)).toBe('out-of-scope');
    // A scoped connection must say where it works.
    const nowhere: any = await client.callTool({ name: 'shapes', arguments: {} });
    expect(reasonOf(nowhere)).toBe('out-of-scope');
    expect(grantCalls).toEqual([]);
  });

  it('positive control: a place inside the scope goes through', async () => {
    const client = await connect(await endpoint(placed), ['garden', 'orchard']);
    const shapes: any = await client.callTool({ name: 'shapes', arguments: { place: 'orchard' } });
    expect(shapes.structuredContent?.refused).toBeUndefined();
    const call: any = await client.callTool({ name: 'call', arguments: { callable: ARCHIVE, place: 'garden' } });
    expect(reasonOf(call)).toBe('refused-by-app');
  });

  it('positive control: a connection with no scope is not limited (unchanged)', async () => {
    const client = await connect(await endpoint(placed), []);
    const shapes: any = await client.callTool({ name: 'shapes', arguments: {} });
    expect(shapes.structuredContent?.refused).toBeUndefined();
  });

  it("the host's inScope still narrows inside the scope", async () => {
    const narrowed = hostWith({ placeInput: { schema: { type: 'string' } }, inScope: (_c, { input }) => (input as any).place !== 'orchard' });
    const client = await connect(await endpoint(narrowed), ['garden', 'orchard']);
    expect(reasonOf(await client.callTool({ name: 'shapes', arguments: { place: 'orchard' } }))).toBe('out-of-scope');
    expect((await client.callTool({ name: 'shapes', arguments: { place: 'garden' } }) as any).structuredContent?.refused).toBeUndefined();
  });
});

describe('MCP3: the connection layer always binds', () => {
  const need = [{ kind: KIND.read, shape: NOTE }] as const;
  const noLayers = { ...declarations, layers: [] };
  const withoutConnection = { ...declarations, layers: declarations.layers.filter((l) => l.iri !== CONNECTION_LAYER) };

  it('no declared layers does not grant everything', () => {
    expect(evaluate({}, need, noLayers).ok).toBe(false);
    expect(effective({}, noLayers)).toEqual([]);
  });

  it('a declaration without the connection layer still holds the connection to its grants', () => {
    const verdict = evaluate({ [WORKSPACE]: new Set(ALL) }, need, withoutConnection);
    expect(verdict.ok).toBe(false);
    expect((verdict as any).missing[0].withheldBy.map((l: any) => l.iri)).toEqual([CONNECTION_LAYER]);
  });

  it('positive control: what the connection was given is allowed', () => {
    const grants = { [WORKSPACE]: new Set(ALL), [CONNECTION_LAYER]: new Set([APP + 'read-notes']) };
    expect(evaluate(grants, need, noLayers)).toEqual({ ok: true });
    expect(evaluate(grants, need, withoutConnection)).toEqual({ ok: true });
    expect(evaluate(grants, need, declarations)).toEqual({ ok: true });
  });
});

describe('owner rule: no role is global — an agent gets only what its person holds in that place', () => {
  // The host's layer is entity-bound: the person holds the editor role in X, nothing in Y.
  const entityBound = hostWith({
    placeInput: { schema: { type: 'string' }, required: true },
    grantsFor: async (_c, call) => ({ [WORKSPACE]: new Set(call?.input.place === 'X' ? ALL : []) }),
  });

  it('a role in X gives the agent nothing in Y, even with an unscoped connection', async () => {
    const client = await connect(await endpoint(entityBound), []);
    const inY: any = await client.callTool({ name: 'call', arguments: { callable: ARCHIVE, place: 'Y' } });
    expect(inY.structuredContent).toMatchObject({ refused: true, reason: 'not-granted', missing: [{ withheldBy: [WORKSPACE] }] });
    expect(ran).toEqual([]);
  });

  it('positive control: the same agent keeps it in X', async () => {
    const client = await connect(await endpoint(entityBound), []);
    const inX: any = await client.callTool({ name: 'call', arguments: { callable: ARCHIVE, place: 'X' } });
    expect(reasonOf(inX)).toBe('refused-by-app'); // passed every decision; the run is the person's own rights
  });
});
