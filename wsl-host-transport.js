// Host infrastructure alias. Only WSL plugins consume this capability;
// Windows Standard continues using the unchanged original subprocess/policy.
import { harnessPackage } from './wsl-native-harness.js';
const { Service } = await harnessPackage('@deepseek-ai/cordis');
export class WslHostTransport extends Service {
  static inject = ['subprocess', 'sandboxPolicy'];
  constructor(ctx) { super(ctx, 'wslHostSubprocess'); this.host = ctx.subprocess; this.policy = ctx.sandboxPolicy; }
  resolveExecutable(...args) { return this.host.resolveExecutable(...args); }
  terminalEnvironment(...args) { return this.host.terminalEnvironment(...args); }
  spawn(spec) { return this.host.spawn(spec); }
  spawnTerminal(spec) { return this.host.spawnTerminal(spec); }
}
export default WslHostTransport;
