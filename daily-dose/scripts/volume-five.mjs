import { VOLUME_FIVE } from '../client/volumes.mjs';
import { planVolume } from './volume-plan.mjs';

// Volume Five: the plan for adding Days 101 to 125, all at once or the next few
// days at a time (scripts/volume-plan.mjs, `partial`), from the private export
// webapp/data/volume-5.json (bin/export-volume-5.sh in the editorial workspace).
export const planVolumeFive = args => planVolume(VOLUME_FIVE, { ...args, partial: true });

// A test export (--stand-in) has made-up descriptions and must never be stored.
export const isStandIn = (volume, descriptions, ids) =>
  Boolean(volume?.standIn) || ids.some(id => /^\s*STAND-IN/i.test(descriptions?.[id] ?? ''));

// How many of the three 375-text caps (completions, seen, rankings) are in the
// live rules; under the old 300 a member's 301st checkmark is refused.
export const capsIn = rules => (rules.match(/size\(\) <= 375\n/g) || []).length;
