import { VOLUME_THREE } from '../client/volumes.mjs';
import { planVolume, daysIn } from './volume-plan.mjs';

// Volume Three: the plan for adding Days 51 to 75 to a programme of 50 days
// (scripts/volume-plan.mjs; live since 12.11.2026).
export const NEW_DAYS = daysIn(VOLUME_THREE);
export const planVolumeThree = args => planVolume(VOLUME_THREE, args);
