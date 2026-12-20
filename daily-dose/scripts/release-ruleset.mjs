import { operatorRequest, project } from './firebase-operator.mjs';

// Rolls the live Firestore rules back to a ruleset that exists already (the id
// update-rules.mjs printed as rollbackRuleset). DRY RUN by default.
//   node scripts/release-ruleset.mjs RULESET_ID [--apply]
const id = process.argv.slice(2).find(a => a !== '--apply');
if (!/^[0-9a-f-]{36}$/.test(id || '')) throw new Error('Usage: node scripts/release-ruleset.mjs RULESET_ID [--apply]');
const base = 'https://firebaserules.googleapis.com/v1';
const releasePath = `projects/${project}/releases/cloud.firestore`, rulesetName = `projects/${project}/rulesets/${id}`;
const target = await operatorRequest(`${base}/${rulesetName}`);
const live = await operatorRequest(`${base}/${releasePath}`);
const caps = [...new Set(target.source.files[0].content.match(/size\(\) <= \d+\n/g) || [])].map(s => s.trim());
console.log(JSON.stringify({ live: live.rulesetName, rollbackTo: rulesetName, created: target.createTime, caps, apply: process.argv.includes('--apply') }));
if (process.argv.includes('--apply')) {
  await operatorRequest(`${base}/${releasePath}`, { release: { name: releasePath, rulesetName }, updateMask: 'rulesetName' }, 'PATCH');
  const verified = await operatorRequest(`${base}/${releasePath}`);
  if (verified.rulesetName !== rulesetName) throw new Error('Release verification failed.');
  console.log(JSON.stringify({ released: verified.rulesetName }));
}
