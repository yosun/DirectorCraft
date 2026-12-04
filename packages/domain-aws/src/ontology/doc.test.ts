/**
 * docs/aws-resource-ontology.md carries two tables generated from the ontology data. This test fails when they are stale.
 * Refresh them with:  UPDATE_ONTOLOGY_DOC=1 npx vitest run packages/domain-aws/src/ontology/doc.test.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { RESOURCE_TYPES } from './index';

const DOC = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../docs/aws-resource-ontology.md');
const START = '<!-- ontology-tables:start -->';
const END = '<!-- ontology-tables:end -->';
const LETTER = { create: 'C', read: 'R', update: 'U', delete: 'D', list: 'L' } as const;

function tables(): string {
  const types = RESOURCE_TYPES.map((t) => {
    const handlers = t.pseudo ? 'none (not a CloudFormation type)' : (['create', 'read', 'update', 'delete', 'list'] as const).map((h) => (t.discovery.handlers.includes(h) ? LETTER[h] : '-')).join('');
    return `| \`${t.cfnType}\` | ${t.scope} | ${t.containers.map((c) => `\`${c.replace('AWS::', '')}\``).join(', ') || 'none'} | ${t.identifier.map((i) => `\`${i}\``).join(', ')} | ${handlers} | ${t.assetId ? `\`${t.assetId}\`` : 'none'} |`;
  });
  const ops = RESOURCE_TYPES.filter((t) => t.operations.length > 0).flatMap((t) =>
    t.operations
      .filter((o) => o.kind !== 'read' && o.kind !== 'list')
      .map((o) => `| \`${t.cfnType}\` | \`${o.id}\` | ${o.support} | ${o.destructive ? 'yes' : 'no'} | ${o.reversible ? 'yes' : 'no'} | \`${o.awsApi}\` |`),
  );
  return [
    '### Types',
    '',
    'Handlers: C create, R read, U update, D delete, L list, as declared by the CloudFormation registry schema.',
    '',
    '| Type | Scope | Inside | Identifier | Handlers | Registry asset |',
    '| --- | --- | --- | --- | --- | --- |',
    ...types,
    '',
    '### Operations',
    '',
    'Read and list operations are `implemented` wherever the schema declares the handler and are left out of this table. The last column is the API namespace; the IAM actions of a `cloudcontrol:` call use the prefix `cloudformation:` (`operations[].permissions`).',
    '',
    '| Type | Operation | Support | Destructive | Reversible | API behind it |',
    '| --- | --- | --- | --- | --- | --- |',
    ...ops,
  ].join('\n');
}

describe('docs/aws-resource-ontology.md', () => {
  const doc = readFileSync(DOC, 'utf8');
  const block = (text: string) => text.slice(text.indexOf(START) + START.length, text.indexOf(END)).trim();

  it('has its generated tables in sync with the ontology', () => {
    expect(doc).toContain(START);
    if (process.env.UPDATE_ONTOLOGY_DOC) {
      writeFileSync(DOC, `${doc.slice(0, doc.indexOf(START) + START.length)}\n\n${tables()}\n\n${doc.slice(doc.indexOf(END))}`);
      return;
    }
    expect(block(doc), 'run: UPDATE_ONTOLOGY_DOC=1 npx vitest run packages/domain-aws/src/ontology/doc.test.ts').toBe(tables());
  });

  it('uses real AWS vocabulary only', () => {
    expect(doc.toLowerCase()).not.toMatch(/barracks|storehouse|blueprint|warcraft|starcraft|reinforce|\bunits?\b/);
  });
});
