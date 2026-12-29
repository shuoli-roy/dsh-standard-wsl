// Legacy alias for the pre-2.3 `./subagent-control` row. DSH 0.4.0's
// @deepseek-ai/dsh-tool-subagent-control registers list_agents, wait_agent and
// send_message from its root plugin, so this wrapper now just mounts that
// package; the old separate-list-agents fallback is retained for older hosts.
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { harnessPackage, harnessPackageUrl } from './native-ubuntu-r1/wsl-native-harness.js';

export const inject = ['tools', 'subagents', 'agents'];
export async function apply(ctx, config = {}) {
  const name = '@deepseek-ai/dsh-tool-subagent-control';
  const control = await harnessPackage(name);
  const { scopeOf } = await harnessPackage('@deepseek-ai/dsh-scope');
  const require = createRequire(harnessPackageUrl(name));
  return applyHostLayout(ctx, control, config,
    () => ctx.tools.get('list_agents', scopeOf(ctx)),
    () => require.resolve(name + '/list-agents'),
    async entry => import(pathToFileURL(entry).href));
}

// Exported for offline branch tests; production supplies real scoped services.
export async function applyHostLayout(ctx, control, config, lookup, resolve, load) {
  // The same owner mounts root first: no independent sibling-readiness race.
  await ctx.plugin(control, config);
  if (lookup() !== undefined) return;
  // Preserve every resolution/load failure: a missing export AND missing tool
  // is unsupported, not evidence that some future host owns discovery.
  await ctx.plugin(await load(resolve()));
  if (lookup() === undefined) throw new Error('WSL subagent control: host did not register list_agents in this preset scope');
}
