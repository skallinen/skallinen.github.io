import { VOLUME_FOUR } from '../client/volumes.mjs';
import { planVolume, daysIn } from './volume-plan.mjs';

// Volume Four: the plan for adding Days 76 to 100 to a programme of 75 days
// (scripts/volume-plan.mjs), from the private export webapp/data/volume-4.json
// (webapp/export_volume4.py in the editorial workspace).
export const NEW_DAYS = daysIn(VOLUME_FOUR);
export const planVolumeFour = args => planVolume(VOLUME_FOUR, args);
