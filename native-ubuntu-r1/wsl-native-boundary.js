// Model-facing boundary between the two execution worlds of this preset.
//
// The preset's tools run inside the distro; the GUI manual terminal is the
// stock Windows terminal. A session's header also keeps the Windows/UNC
// workspace spelling the user selected in the GUI, while every tool operates on
// the Linux spelling. This plugin contributes one system-prompt context that
// states those facts and rewrites the host working-directory line to the Linux
// spelling for the MODEL only. It never changes the session header, the
// persisted working-directory event, the host display, or the GUI terminal.

import { harnessPackage } from './wsl-native-harness.js';
import { resolveWslConfig } from '../wsl-settings.js';
import { renderBoundaryContext, rewriteWorkingDirectoryContexts } from './wsl-native-boundary-text.js';

const { scopeOf, scopeChainOf } = await harnessPackage('@deepseek-ai/dsh-scope');

export const name = 'wsl-native-boundary';
export const inject = ['sandboxPolicy', 'systemPrompt'];

export function apply(ctx, config = {}) {
  const resolved = resolveWslConfig(config);
  const generation = scopeOf(ctx);
  if (!generation) throw new Error('WSL boundary must mount inside a preset revision scope');
  const workingDirectory = ctx.get('workingDirectory');
  const matches = agent => agent?.ctx && scopeChainOf(scopeOf(agent.ctx)).includes(generation);
  const hostCwdOf = session => {
    try {
      return workingDirectory?.get?.(session) ?? session?.header?.cwd;
    } catch {
      return session?.header?.cwd;
    }
  };
  const policyOf = session => {
    try {
      return ctx.sandboxPolicy.resolve({ session });
    } catch {
      return undefined;
    }
  };
  ctx.systemPrompt.context({
    name: 'wsl-native-boundary',
    // After the host policy/working-directory contexts and the startup report.
    order: 95,
    text: context => {
      const agent = context.agent;
      if (!agent || !matches(agent)) return '';
      const hostCwd = hostCwdOf(agent.session);
      const policy = policyOf(agent.session);
      return renderBoundaryContext(policy, {
        hostCwd,
        linuxCwd: policy?.workspaceRoot,
        distro: resolved.distro,
      });
    },
  });
  // `prepend` makes this handler the outermost wrapper among the assemble
  // listeners: its post-`next()` rewrite runs last, so the model-visible text is
  // the Linux spelling even when the host contribution restored its own line.
  ctx.on('system-prompt/assemble', async (assembly, context, next) => {
    const result = await next();
    const agent = context.agent;
    if (!agent || !matches(agent)) return result;
    return rewriteWorkingDirectoryContexts(result, hostCwdOf(agent.session), resolved.distro);
  }, { prepend: true });
}
