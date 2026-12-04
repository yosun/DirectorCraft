/**
 * The ontology must agree with the CloudFormation registry schema (assets/registry/cfn-handlers.generated.json, produced by
 * assets/pipeline/index-cfn.mjs). When AWS changes a schema, regenerate the file; this test then names what the ontology must follow.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import cfn from '../../assets/registry/cfn-handlers.generated.json';
import { HANDLERS } from './build';
import { RESOURCE_TYPES } from './index';

interface Gen {
  primaryIdentifier: string[];
  handlers: string[];
  handlerPermissions: Record<string, string[]>;
  listRequires: string[][];
  readOnly: string[];
  createOnly: string[];
  updatable: string[];
  required: string[];
}
const gen = cfn.types as unknown as Record<string, Gen>;
const real = RESOURCE_TYPES.filter((t) => !t.pseudo);
const CC_HANDLER: Record<string, string> = { 'cloudcontrol:CreateResource': 'create', 'cloudcontrol:GetResource': 'read', 'cloudcontrol:UpdateResource': 'update', 'cloudcontrol:DeleteResource': 'delete', 'cloudcontrol:ListResources': 'list' };

describe('ontology agrees with the CloudFormation registry schema', () => {
  it('covers exactly the real types of the ontology', () => {
    expect(Object.keys(gen).sort()).toEqual(real.map((t) => t.cfnType).sort());
    for (const t of RESOURCE_TYPES.filter((x) => x.pseudo)) expect(gen[t.cfnType]).toBeUndefined();
  });

  for (const t of real) {
    const g = gen[t.cfnType]!;
    describe(t.cfnType, () => {
      it('declares the same handlers and primary identifier', () => {
        expect(HANDLERS.filter((h) => t.discovery.handlers.includes(h))).toEqual(g.handlers);
        expect(t.identifier).toEqual(g.primaryIdentifier);
      });
      it('lists only properties that can change after creation as updatable', () => {
        const bad = t.updatableProps.filter((p) => !g.updatable.includes(p));
        expect(bad, `not updatable per the schema (createOnly, readOnly or unknown): ${bad.join(', ')}`).toEqual([]);
      });
      it('asks in its create form only for properties the model has, and never for a read-only one', () => {
        const json = z.toJSONSchema(t.createSchema, { io: 'input', unrepresentable: 'any' }) as { properties?: Record<string, unknown>; required?: string[] };
        const all = new Set([...g.updatable, ...g.createOnly, ...g.readOnly]);
        for (const k of Object.keys(json.properties ?? {})) {
          expect(all.has(k), `${k} is not a property of ${t.cfnType}`).toBe(true);
          expect(g.readOnly.includes(k), `${k} is read-only`).toBe(false);
        }
        for (const r of g.required) expect(json.required ?? [], `${r} is required by the schema`).toContain(r);
      });
      it('offers a Cloud Control operation exactly for the handlers the schema declares, with their IAM actions', () => {
        for (const o of t.operations) {
          const h = CC_HANDLER[o.awsApi];
          if (!h) continue;
          if (o.support === 'unsupported') expect(g.handlers, `${o.id} is unsupported but ${h} is declared`).not.toContain(h);
          else expect(g.handlers, `${o.id} runs through Cloud Control but ${h} is not declared`).toContain(h);
          if (o.support === 'implemented') for (const p of g.handlerPermissions[h] ?? []) expect(o.permissions, `${o.id} permissions`).toContain(p);
        }
        for (const h of g.handlers) {
          expect(
            t.operations.some((o) => CC_HANDLER[o.awsApi] === h && o.support === 'implemented'),
            `${h} is declared by the schema, so the ontology must offer it as implemented`,
          ).toBe(true);
        }
      });
    });
  }
});
