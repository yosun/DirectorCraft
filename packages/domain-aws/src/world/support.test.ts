import { describe, expect, it } from 'vitest';
import { supportOf } from '../ontology';
import { CAPABILITY_SUPPORT } from './support';

/** The card's support level must be the ontology's, never a second opinion. */
const MAP: Record<string, [string, string]> = {
  'set-desired-capacity': ['AWS::AutoScaling::AutoScalingGroup', 'set-desired-capacity'],
  'terminate-instance': ['AWS::AutoScaling::AutoScalingGroup', 'terminate-instance'],
  'start-instance': ['AWS::EC2::Instance', 'start'],
  'stop-instance': ['AWS::EC2::Instance', 'stop'],
  'invoke-lambda': ['AWS::Lambda::Function', 'invoke'],
};
describe('command card support labels', () => {
  for (const [cap, [type, op]] of Object.entries(MAP)) {
    it(`${cap} says what the ontology says about ${type} ${op}`, () => {
      expect(CAPABILITY_SUPPORT[cap]?.level).toBe(supportOf(type, op));
    });
  }
  it('uses plain AWS words and says Live is not verified wherever it claims implemented', () => {
    for (const [id, s] of Object.entries(CAPABILITY_SUPPORT)) {
      expect(s.text.length, id).toBeGreaterThan(10);
      if (s.level === 'implemented') expect(s.text, id).toMatch(/not verified/i);
    }
  });
});
