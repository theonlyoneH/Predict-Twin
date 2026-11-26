import { describe, expect, it } from 'vitest';
import { DEMO_SPEED_FACTOR } from '../src/degradation';

describe('harness', () => {
  it('runs', () => expect(DEMO_SPEED_FACTOR).toBeGreaterThan(0));
});
