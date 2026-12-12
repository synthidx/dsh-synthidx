// Persisted OAuth state for this plugin: dynamic client registration records,
// issued tokens, and the discovery snapshot needed to refresh or revoke them.
// One JSON file per DSH home, written 0600 through an atomic rename.
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const emptyState = () => ({ clientInformation: {}, tokens: undefined, discovery: undefined });

export class TokenStore {
  /**
   * @param {string} file - Absolute path of the state file.
   * @param {{ warn(message: string): void }} logger - Cordis logger for recovery diagnostics.
   */
  constructor(file, logger) {
    this.file = file;
    this.logger = logger;
    this.data = this.load();
  }

  load() {
    let text;
    try {
      text = readFileSync(this.file, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') return emptyState();
      this.logger.warn(
        `dsh-synthidx: cannot read stored OAuth state at ${this.file}: ${String(error)}`,
      );
      return emptyState();
    }
    try {
      const parsed = JSON.parse(text);
      return {
        clientInformation: parsed.clientInformation ?? {},
        tokens: parsed.tokens,
        discovery: parsed.discovery,
      };
    } catch (error) {
      this.logger.warn(
        `dsh-synthidx: ignoring unreadable OAuth state at ${this.file}; sign in again to rebuild it: ${String(error)}`,
      );
      return emptyState();
    }
  }

  save() {
    const directory = dirname(this.file);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temporary = join(directory, `.oauth-${process.pid}-${Date.now()}.tmp`);
    writeFileSync(temporary, `${JSON.stringify(this.data, undefined, 2)}\n`, { mode: 0o600 });
    chmodSync(temporary, 0o600);
    renameSync(temporary, this.file);
  }

  firstClientInformation() {
    const entries = Object.values(this.data.clientInformation);
    return entries.at(-1);
  }

  clientInformationFor(issuer) {
    return issuer === undefined
      ? this.firstClientInformation()
      : this.data.clientInformation[issuer];
  }

  setClientInformation(info, issuer) {
    const key = info?.issuer ?? issuer ?? 'default';
    this.data.clientInformation[key] = info;
    this.save();
  }

  tokens() {
    return this.data.tokens;
  }

  setTokens(tokens) {
    this.data.tokens = tokens;
    this.save();
  }

  clearTokens() {
    if (this.data.tokens === undefined) return;
    this.data.tokens = undefined;
    this.save();
  }

  discovery() {
    return this.data.discovery;
  }

  setDiscovery(discovery) {
    this.data.discovery = discovery;
    this.save();
  }
}
