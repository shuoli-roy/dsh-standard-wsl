// Client half of dsh-standard-wsl for DSH 0.4.0-rc.2.
//
// The preset's Host rows are unchanged. This browser module adds:
//   - a Plugins-page policy settings page (bundle and row entries) backed by
//     the shared rc.2 configForms service for the Host `wsl-policy-settings` row;
//   - the plugin's own GitHub-release update controls, using the shared
//     shuoli-roy updater helper copied from github-updater.js.
//
// Only `slots` and `locale` are top-level dependencies so the WSL Host main
// functionality is never blocked by an optional client service. Settings UI
// registers through a scoped `inject(['configForms', 'slots', 'locale'])`, and
// the updater helper waits for its own optional Remote services.
window.__ModuleLoader__.load({
  id: 'dsh-standard-wsl',
  factory(require) {
    const React = require('react');
    const module = { exports: {} };
    const h = React.createElement;
    const { useCallback, useEffect, useState, useSyncExternalStore } = React;

    const LOCALE_NS = 'dsh-standard-wsl';
    const BUNDLE_KEY = 'dsh-standard-wsl';
    const ROW_KEY = 'dsh-standard-wsl#wsl-policy-settings';
    const SETTINGS_NAMESPACE = 'wsl-policy-settings';
    const KNOWN_MODES = ['workspace-write', 'read-only', 'danger-full-access'];

    // The factory body embeds github-updater.js verbatim between these markers.
    // scripts/build-client.cjs replaces the placeholder; test/client-check.cjs
    // asserts this copy still matches the root helper.
    // >>> BEGIN inlined github-updater.js
/*__GITHUB_UPDATER_SOURCE__*/
    // <<< END inlined github-updater.js

    const STRINGS = {
      en: {
        title: 'WSL policy settings',
        subtitle: 'Defaults and extra writable roots for the WSL Standard preset. Changes are saved to the Host wsl-policy-settings row.',
        summary: 'WSL policy settings and extra writable roots.',
        loading: 'Loading WSL policy settings…',
        unavailable: 'WSL policy settings are unavailable in this deployment. Enable the Host wsl-policy-settings row to edit them here.',
        readonlyNotice: 'Read-only: this deployment does not accept settings writes. Controls are disabled.',
        defaultModeLabel: 'Default file access mode',
        defaultModeHint: 'An explicit session permission or an approved escalation takes precedence over this default.',
        defaultModeUnset: 'Use preset default (unset)',
        modeWorkspaceWrite: 'workspace-write — workspace only',
        modeReadOnly: 'read-only — read only',
        modeDangerFullAccess: 'danger-full-access — full access',
        modeUnknown: 'Unknown mode: {value}',
        effectiveMode: 'Current effective mode: {value}',
        sourceUser: 'Source: user override',
        sourceDefault: 'Source: preset or deployment default (unset)',
        modeSaving: 'Saving default mode…',
        modeSaved: 'Default mode saved.',
        modeUnsetSaved: 'Default mode reset to the preset default.',
        modeRejected: 'The Host rejected the default mode change. The saved value is unchanged; check settings write access and the Host log.',
        modeChanged: 'Settings changed elsewhere. Try again.',
        rootsLabel: 'Additional writable Windows roots',
        rootsHint: 'One absolute path per line. The WSL policy accepts Linux paths (/home/...), Windows drive paths (D:\\...), and this distro’s UNC paths (\\\\wsl.localhost\\...). Relative paths, symlink aliases, and protected system or temporary roots are rejected when a tool runs.',
        rootsPlaceholder: 'D:\\work\\project\\node_modules\n/home/me/shared',
        rootsEffective: 'Current effective roots:',
        rootsEffectiveCount: 'Current effective roots ({count}):',
        rootsNone: 'None',
        rootsWritable: 'Write access: writable',
        rootsReadOnly: 'Write access: read-only',
        rootsSave: 'Save roots',
        saving: 'Saving…',
        resetDraft: 'Reset draft to effective values',
        rootsSaved: 'Writable roots saved.',
        rootsUnsetSaved: 'Writable roots cleared (using the preset default).',
        rootsRejected: 'The Host rejected the writable-roots change. The saved value is unchanged; check settings write access and the Host log.',
        invalidRootLine: 'Line {line} is not an absolute path: {value}',
        invalidRootsHint: 'Use an absolute path such as /home/me/work, D:\\work, or \\\\wsl.localhost\\Ubuntu\\home\\me\\work.',
        conflict: 'Settings changed elsewhere while you were editing. Review the current effective values and reset the draft before saving.',
        saveError: 'Could not save: {detail}',
        unknownError: 'Unknown error',
      },
      zh: {
        title: 'WSL 策略设置',
        subtitle: 'WSL Standard 预设的默认文件访问策略与额外可写目录。更改会保存到 Host 的 wsl-policy-settings 行。',
        summary: 'WSL 策略设置与额外可写目录。',
        loading: '正在加载 WSL 策略设置…',
        unavailable: '当前部署未提供 WSL 策略设置。请启用 Host 的 wsl-policy-settings 行后再在此编辑。',
        readonlyNotice: '只读：当前部署不接受设置写入，控件已禁用。',
        defaultModeLabel: '默认文件访问模式',
        defaultModeHint: '会话中显式选择的权限或已批准的权限提升优先于此默认值。',
        defaultModeUnset: '使用预设默认（未设置）',
        modeWorkspaceWrite: 'workspace-write — 仅工作区可写',
        modeReadOnly: 'read-only — 只读',
        modeDangerFullAccess: 'danger-full-access — 完全访问',
        modeUnknown: '未知模式：{value}',
        effectiveMode: '当前生效模式：{value}',
        sourceUser: '来源：用户覆盖',
        sourceDefault: '来源：预设或部署默认（未设置）',
        modeSaving: '正在保存默认模式…',
        modeSaved: '默认模式已保存。',
        modeUnsetSaved: '已恢复为预设默认模式（未设置覆盖）。',
        modeRejected: 'Host 拒绝了默认模式更改，已保存的值未改变。请检查设置写入权限与 Host 日志。',
        modeChanged: '设置已在其他地方更新，请重试。',
        rootsLabel: '额外的可写 Windows 目录',
        rootsHint: '每行一个绝对路径。WSL 策略接受 Linux 路径（/home/...）、Windows 驱动器路径（D:\\...）以及此发行版的 UNC 路径（\\\\wsl.localhost\\...）。相对路径、符号链接别名以及受保护的系统或临时根目录会在工具运行时被拒绝。',
        rootsPlaceholder: 'D:\\work\\project\\node_modules\n/home/me/shared',
        rootsEffective: '当前生效目录：',
        rootsEffectiveCount: '当前生效目录（{count} 个）：',
        rootsNone: '无',
        rootsWritable: '写入权限：可写',
        rootsReadOnly: '写入权限：只读',
        rootsSave: '保存目录',
        saving: '保存中…',
        resetDraft: '恢复为当前生效值',
        rootsSaved: '可写目录已保存。',
        rootsUnsetSaved: '可写目录已清空（使用预设默认）。',
        rootsRejected: 'Host 拒绝了可写目录更改，已保存的值未改变。请检查设置写入权限与 Host 日志。',
        invalidRootLine: '第 {line} 行不是绝对路径：{value}',
        invalidRootsHint: '请使用绝对路径，例如 /home/me/work、D:\\work 或 \\\\wsl.localhost\\Ubuntu\\home\\me\\work。',
        conflict: '你编辑期间设置已在其他地方更新。请先查看当前生效值并恢复草稿，再重新保存。',
        saveError: '保存失败：{detail}',
        unknownError: '未知错误',
      },
    };

    const STYLES = `
      .dsw-standard-wsl-settings {
        display: flex;
        flex-direction: column;
        gap: 14px;
        min-width: 0;
        color: var(--dsw-alias-label-primary, #1f1f1f);
        font-size: 13px;
        line-height: 1.55;
      }
      .dsw-standard-wsl-settings * { box-sizing: border-box; }
      .dsw-sws-header { display: flex; flex-direction: column; gap: 4px; }
      .dsw-sws-title { margin: 0; font-size: 16px; font-weight: 600; line-height: 1.35; }
      .dsw-sws-subtitle { margin: 0; color: var(--dsw-alias-label-secondary, #666); }
      .dsw-sws-body { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
      .dsw-sws-field {
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-width: 0;
        padding: 12px 14px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12));
        border-radius: 10px;
        background: var(--dsw-alias-bg-layer-1, transparent);
      }
      .dsw-sws-label {
        display: flex;
        flex-direction: column;
        gap: 6px;
        font-weight: 600;
        color: var(--dsw-alias-label-primary, inherit);
      }
      .dsw-sws-select, .dsw-sws-textarea {
        width: 100%;
        min-width: 0;
        font: inherit;
        font-weight: 400;
        color: var(--dsw-alias-label-primary, inherit);
        background: var(--dsw-alias-bg-layer-2, transparent);
        border: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.2));
        border-radius: 8px;
        padding: 8px 10px;
      }
      .dsw-sws-select { max-width: 420px; }
      .dsw-sws-textarea {
        min-height: 92px;
        resize: vertical;
        font-family: ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace;
        font-size: 12px;
        line-height: 1.5;
      }
      .dsw-sws-select:focus-visible, .dsw-sws-textarea:focus-visible, .dsw-sws-button:focus-visible {
        outline: 2px solid var(--dsw-alias-brand-primary, #4d93f8);
        outline-offset: 1px;
      }
      .dsw-sws-select:disabled, .dsw-sws-textarea:disabled, .dsw-sws-button:disabled {
        opacity: 0.55;
        cursor: not-allowed;
      }
      .dsw-sws-hint, .dsw-sws-muted { margin: 0; font-size: 12px; color: var(--dsw-alias-label-secondary, #666); }
      .dsw-sws-meta { margin: 0; font-size: 12px; color: var(--dsw-alias-label-tertiary, #777); }
      .dsw-sws-effective { margin: 0; font-size: 12px; color: var(--dsw-alias-label-secondary, #666); }
      .dsw-sws-effective code, .dsw-sws-roots code {
        font-family: ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace;
        font-size: 12px;
        word-break: break-all;
        color: var(--dsw-alias-label-primary, inherit);
      }
      .dsw-sws-roots { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 2px; }
      .dsw-sws-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
      .dsw-sws-button {
        font: inherit;
        font-weight: 500;
        padding: 6px 12px;
        border-radius: 8px;
        border: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.2));
        background: var(--dsw-alias-bg-layer-2, transparent);
        color: var(--dsw-alias-label-primary, inherit);
        cursor: pointer;
      }
      .dsw-sws-button.is-primary {
        border-color: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary, #222));
        background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary, #222));
        color: var(--dsw-alias-label-primary-foreground, #fff);
      }
      .dsw-sws-notice {
        margin: 0;
        padding: 8px 10px;
        border-radius: 8px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12));
        font-size: 12px;
        color: var(--dsw-alias-label-secondary, #666);
        overflow-wrap: anywhere;
      }
      .dsw-sws-notice.is-error {
        border-color: var(--dsw-alias-state-error-primary, #b00020);
        color: var(--dsw-alias-state-error-primary, #b00020);
      }
      .dsw-sws-notice.is-success {
        border-color: var(--dsw-alias-state-success-primary, #0a7d4f);
        color: var(--dsw-alias-state-success-primary, #0a7d4f);
      }
    `;

    function hasOwn(value, key) {
      return value !== null && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, key);
    }

    function valueOf(snapshot) {
      return snapshot !== null && typeof snapshot === 'object' && snapshot.value !== null
        && typeof snapshot.value === 'object' && !Array.isArray(snapshot.value)
        ? snapshot.value
        : {};
    }

    function rootsToText(roots) {
      return Array.isArray(roots) ? roots.map(root => String(root)).join('\n') : '';
    }

    function parseRootLines(text) {
      return String(text === undefined || text === null ? '' : text)
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line.length > 0);
    }

    function isAbsoluteRootLine(line) {
      if (typeof line !== 'string' || line.length === 0) return false;
      if (/^[A-Za-z]:[\\/]/.test(line)) return true;
      if (line.startsWith('\\\\')) return true;
      return line.startsWith('/') && !line.startsWith('//');
    }

    function findInvalidRoot(roots) {
      for (let index = 0; index < roots.length; index += 1) {
        if (!isAbsoluteRootLine(roots[index])) return { line: index + 1, value: roots[index] };
      }
      return undefined;
    }

    function formatMessage(template, params) {
      if (!params) return template;
      return template.replace(/\{(\w+)\}/g, (match, name) => (hasOwn(params, name) ? String(params[name]) : match));
    }

    function describeError(error, fallback) {
      let detail = '';
      if (typeof error === 'string') detail = error;
      else if (error !== null && typeof error === 'object') {
        if (typeof error.message === 'string' && error.message.trim().length > 0) detail = error.message;
        else if (error.error !== null && typeof error.error === 'object' && typeof error.error.message === 'string') detail = error.error.message;
        else {
          try { detail = JSON.stringify(error); } catch (_error) { detail = String(error); }
        }
      } else if (error !== undefined && error !== null) detail = String(error);
      detail = detail.replace(/\s+/g, ' ').trim();
      if (detail.length > 400) detail = detail.slice(0, 400) + '…';
      return detail.length > 0 ? detail : fallback;
    }

    function reportWarning(ctx, message, error) {
      try {
        if (ctx && ctx.logger && typeof ctx.logger.warn === 'function') ctx.logger.warn(message, error);
        else if (typeof console !== 'undefined' && typeof console.warn === 'function') console.warn('[dsh-standard-wsl] ' + message, error);
      } catch (_error) { /* diagnostics never block settings or updates */ }
    }

    /**
     * Build one policy settings component bound to the shared ConfigForm for
     * `wsl-policy-settings`. The same component is registered for the bundle
     * config and the row config slots.
     */
    function createPolicySettingsPage(form, fallbackT) {
      return function WslPolicySettingsPage(props) {
        const pageProps = props || {};
        const t = typeof pageProps.t === 'function' ? pageProps.t : fallbackT;

        // Equivalent to useSyncExternalStore(form.subscribe, form.getSnapshot,
        // form.getSnapshot), with stable wrappers because ConfigFormController's
        // methods read `this` and React needs stable callback identities.
        const subscribe = useCallback(listener => form.subscribe(listener), [form]);
        const readSnapshot = useCallback(() => form.getSnapshot(), [form]);
        const current = useSyncExternalStore(subscribe, readSnapshot, readSnapshot);
        const snapshot = current !== null && typeof current === 'object'
          ? current
          : { status: 'loading', value: undefined, user: undefined, base: undefined, revision: undefined, writable: false };

        const status = snapshot.status === 'ready' || snapshot.status === 'unavailable' ? snapshot.status : 'loading';
        const ready = status === 'ready';
        const writable = ready && snapshot.writable === true;
        const value = valueOf(snapshot);
        const effectiveRoots = Array.isArray(value.windowsWritableRoots) ? value.windowsWritableRoots : [];
        const effectiveRootsText = rootsToText(effectiveRoots);
        const effectiveMode = value.defaultMode === undefined || value.defaultMode === null ? '—' : String(value.defaultMode);
        const userMode = hasOwn(snapshot.user, 'defaultMode') ? snapshot.user.defaultMode : undefined;
        const selectedMode = typeof userMode === 'string' ? userMode : '';

        const [pendingMode, setPendingMode] = useState(null);
        const [modeSaving, setModeSaving] = useState(false);
        const [modeNotice, setModeNotice] = useState(null);
        const [rootsSaving, setRootsSaving] = useState(false);
        const [rootsNotice, setRootsNotice] = useState(null);
        const [draft, setDraft] = useState(effectiveRootsText);
        const [draftDirty, setDraftDirty] = useState(false);
        const [draftRevision, setDraftRevision] = useState(snapshot.revision);

        const busy = modeSaving || rootsSaving;
        const controlsDisabled = !writable || busy;
        const selectMode = pendingMode !== null ? pendingMode : selectedMode;

        // Keep an untouched draft in sync with Host changes; a dirty draft is
        // preserved and compared by revision so concurrent edits are visible.
        useEffect(() => {
          if (draftDirty) return;
          setDraft(effectiveRootsText);
          setDraftRevision(snapshot.revision);
        }, [effectiveRootsText, snapshot.revision, draftDirty]);

        const rootsConflict = draftDirty
          && snapshot.revision !== undefined
          && draftRevision !== undefined
          && snapshot.revision !== draftRevision;

        async function onModeChange(event) {
          const next = event.target.value;
          if (!writable || busy) return;
          const live = form.getSnapshot();
          if (!live || live.status !== 'ready' || live.writable !== true) return;
          if (snapshot.revision !== undefined && live.revision !== snapshot.revision) {
            setModeNotice({ kind: 'error', text: t('modeChanged') });
            return;
          }
          setPendingMode(next);
          setModeSaving(true);
          setModeNotice(null);
          try {
            const accepted = next === ''
              ? await form.unset('defaultMode')
              : await form.set('defaultMode', next);
            if (accepted) {
              setModeNotice({ kind: 'success', text: t(next === '' ? 'modeUnsetSaved' : 'modeSaved') });
            } else {
              setModeNotice({ kind: 'error', text: t('modeRejected') });
            }
          } catch (error) {
            setModeNotice({ kind: 'error', text: t('saveError', { detail: describeError(error, t('unknownError')) }) });
          } finally {
            setPendingMode(null);
            setModeSaving(false);
          }
        }

        function onRootsChange(event) {
          if (!writable || busy) return;
          if (!draftDirty) {
            setDraftRevision(snapshot.revision);
            setDraftDirty(true);
          }
          setDraft(event.target.value);
          setRootsNotice(null);
        }

        function resetDraft() {
          const live = form.getSnapshot();
          const next = live && live.status === 'ready' ? live : snapshot;
          setDraft(rootsToText(valueOf(next).windowsWritableRoots));
          setDraftRevision(next.revision);
          setDraftDirty(false);
          setRootsNotice(null);
        }

        async function saveRoots() {
          if (!writable || busy || rootsConflict) return;
          const live = form.getSnapshot();
          if (!live || live.status !== 'ready' || live.writable !== true) return;
          if (draftRevision !== undefined && live.revision !== draftRevision) {
            setRootsNotice({ kind: 'error', text: t('conflict') });
            return;
          }
          const roots = parseRootLines(draft);
          if (roots.length > 0) {
            const invalid = findInvalidRoot(roots);
            if (invalid !== undefined) {
              setRootsNotice({
                kind: 'error',
                text: t('invalidRootLine', { line: invalid.line, value: invalid.value }) + ' ' + t('invalidRootsHint'),
              });
              return;
            }
          }
          setRootsSaving(true);
          setRootsNotice(null);
          try {
            const accepted = roots.length === 0
              ? await form.unset('windowsWritableRoots')
              : await form.set('windowsWritableRoots', roots);
            if (accepted) {
              const latest = form.getSnapshot();
              setDraft(rootsToText(valueOf(latest).windowsWritableRoots));
              setDraftRevision(latest.revision);
              setDraftDirty(false);
              setRootsNotice({ kind: 'success', text: t(roots.length === 0 ? 'rootsUnsetSaved' : 'rootsSaved') });
            } else {
              setRootsNotice({ kind: 'error', text: t('rootsRejected') });
            }
          } catch (error) {
            setRootsNotice({ kind: 'error', text: t('saveError', { detail: describeError(error, t('unknownError')) }) });
          } finally {
            setRootsSaving(false);
          }
        }

        if (pageProps.view === 'summary') {
          return h('span', { className: 'dsw-standard-wsl-summary', 'data-standard-wsl-policy-summary': '' }, t('summary'));
        }

        const modeOptions = [
          { value: '', label: t('defaultModeUnset') },
          { value: 'workspace-write', label: t('modeWorkspaceWrite') },
          { value: 'read-only', label: t('modeReadOnly') },
          { value: 'danger-full-access', label: t('modeDangerFullAccess') },
        ];
        if (selectedMode !== '' && !KNOWN_MODES.includes(selectedMode)) {
          modeOptions.push({ value: selectedMode, label: t('modeUnknown', { value: selectedMode }) });
        }
        const modeIsUser = hasOwn(snapshot.user, 'defaultMode');
        const rootsAreUser = hasOwn(snapshot.user, 'windowsWritableRoots');

        const body = [];
        body.push(h('div', { className: 'dsw-sws-header', key: 'header' },
          h('h3', { className: 'dsw-sws-title' }, t('title')),
          h('p', { className: 'dsw-sws-subtitle' }, t('subtitle')),
        ));

        if (status === 'loading') {
          body.push(h('p', {
            className: 'dsw-sws-notice', role: 'status', key: 'loading', 'data-standard-wsl-loading': '',
          }, t('loading')));
        } else if (status === 'unavailable') {
          body.push(h('p', {
            className: 'dsw-sws-notice', role: 'status', key: 'unavailable', 'data-standard-wsl-unavailable': '',
          }, t('unavailable')));
        } else {
          if (!writable) {
            body.push(h('p', {
              className: 'dsw-sws-notice', role: 'status', key: 'readonly', 'data-standard-wsl-readonly': '',
            }, t('readonlyNotice')));
          }

          body.push(h('div', { className: 'dsw-sws-body', key: 'body' },
            h('div', { className: 'dsw-sws-field', 'data-standard-wsl-mode-field': '' },
              h('label', { className: 'dsw-sws-label' }, t('defaultModeLabel'),
                h('select', {
                  className: 'dsw-sws-select',
                  'data-standard-wsl-mode-select': '',
                  value: selectMode,
                  onChange: onModeChange,
                  disabled: controlsDisabled,
                  'aria-label': t('defaultModeLabel'),
                }, modeOptions.map(option => h('option', {
                  key: option.value,
                  value: option.value,
                  disabled: option.value !== '' && !KNOWN_MODES.includes(option.value),
                }, option.label))),
              ),
              h('p', { className: 'dsw-sws-hint' }, t('defaultModeHint')),
              h('p', {
                className: 'dsw-sws-effective',
                'data-standard-wsl-effective-mode': '',
                'data-standard-wsl-effective-mode-value': effectiveMode,
              }, t('effectiveMode', { value: effectiveMode })),
              h('p', {
                className: 'dsw-sws-meta',
                'data-standard-wsl-mode-source': modeIsUser ? 'user' : 'default',
              }, t(modeIsUser ? 'sourceUser' : 'sourceDefault')),
              modeSaving
                ? h('p', {
                  className: 'dsw-sws-notice', role: 'status', 'data-standard-wsl-mode-saving': '',
                }, t('modeSaving'))
                : modeNotice === null
                  ? null
                  : h('p', {
                    className: 'dsw-sws-notice is-' + modeNotice.kind,
                    role: modeNotice.kind === 'error' ? 'alert' : 'status',
                    'data-standard-wsl-mode-notice': modeNotice.kind,
                  }, modeNotice.text),
            ),

            h('div', { className: 'dsw-sws-field', 'data-standard-wsl-roots-field': '' },
              h('label', { className: 'dsw-sws-label' }, t('rootsLabel'),
                h('textarea', {
                  className: 'dsw-sws-textarea',
                  'data-standard-wsl-roots-input': '',
                  rows: 4,
                  spellCheck: false,
                  value: draft,
                  onChange: onRootsChange,
                  disabled: controlsDisabled,
                  placeholder: t('rootsPlaceholder'),
                  'aria-label': t('rootsLabel'),
                }),
              ),
              h('p', { className: 'dsw-sws-hint' }, t('rootsHint')),
              h('p', { className: 'dsw-sws-effective' }, effectiveRoots.length > 0
                ? t('rootsEffectiveCount', { count: effectiveRoots.length })
                : t('rootsEffective')),
              effectiveRoots.length > 0
                ? h('ul', { className: 'dsw-sws-roots', 'data-standard-wsl-effective-roots': '' },
                  effectiveRoots.map((root, index) => h('li', { key: index }, h('code', null, String(root)))))
                : h('p', { className: 'dsw-sws-muted', 'data-standard-wsl-effective-roots': '' }, t('rootsNone')),
              h('p', {
                className: 'dsw-sws-meta',
                'data-standard-wsl-roots-access': writable ? 'writable' : 'readonly',
              }, t(writable ? 'rootsWritable' : 'rootsReadOnly') + ' · ' + t(rootsAreUser ? 'sourceUser' : 'sourceDefault')),
              rootsConflict
                ? h('p', {
                  className: 'dsw-sws-notice is-error', role: 'alert', 'data-standard-wsl-roots-conflict': '',
                }, t('conflict'))
                : null,
              h('div', { className: 'dsw-sws-actions' },
                h('button', {
                  type: 'button',
                  className: 'dsw-sws-button is-primary',
                  'data-standard-wsl-roots-save': '',
                  onClick: saveRoots,
                  disabled: controlsDisabled || rootsConflict,
                }, rootsSaving ? t('saving') : t('rootsSave')),
                h('button', {
                  type: 'button',
                  className: 'dsw-sws-button',
                  'data-standard-wsl-roots-reset': '',
                  onClick: resetDraft,
                  disabled: busy || !draftDirty,
                }, t('resetDraft')),
              ),
              rootsSaving
                ? h('p', {
                  className: 'dsw-sws-notice', role: 'status', 'data-standard-wsl-roots-saving': '',
                }, t('saving'))
                : rootsNotice === null
                  ? null
                  : h('p', {
                    className: 'dsw-sws-notice is-' + rootsNotice.kind,
                    role: rootsNotice.kind === 'error' ? 'alert' : 'status',
                    'data-standard-wsl-roots-notice': rootsNotice.kind,
                  }, rootsNotice.text),
            ),
          ));
        }

        return h('section', {
          className: 'dsw-standard-wsl-settings',
          'data-standard-wsl-policy-settings': '',
          'aria-busy': busy || status === 'loading' ? 'true' : 'false',
        }, h('style', null, STYLES), ...body);
      };
    }

    /** Register the Plugins-page bundle and row settings entries. */
    function registerPolicySettings(scope, fallbackT) {
      if (!scope || !scope.slots || typeof scope.slots.inject !== 'function' || typeof scope.slots.register !== 'function') return;
      if (!scope.configForms || typeof scope.configForms.get !== 'function') return;
      const form = scope.configForms.get(SETTINGS_NAMESPACE);
      if (!form || typeof form.getSnapshot !== 'function' || typeof form.subscribe !== 'function') return;
      const page = createPolicySettingsPage(form, fallbackT);
      const entries = [
        ['plugins.bundle.config', BUNDLE_KEY],
        ['plugins.row.config', ROW_KEY],
      ];
      for (const [name, key] of entries) {
        scope.slots.inject(name, () => scope.slots.register({ name, key, locale: LOCALE_NS }, page));
      }
    }

    function apply(ctx) {
      let translate = (key, params) => formatMessage(hasOwn(STRINGS.en, key) ? STRINGS.en[key] : key, params);

      // Locale first: the slot's `t` seat and the fallback both resolve this
      // namespace. A locale failure must not stop the updater or settings page.
      try {
        if (ctx.locale && typeof ctx.locale.register === 'function') {
          const register = () => {
            try {
              return ctx.locale.register(LOCALE_NS, { en: STRINGS.en, zh: STRINGS.zh });
            } catch (error) {
              reportWarning(ctx, 'locale dictionary registration failed', error);
              return () => {};
            }
          };
          if (typeof ctx.effect === 'function') ctx.effect(register, 'dsh-standard-wsl: locale dictionary');
          else register();
        }
        if (ctx.locale && typeof ctx.locale.bind === 'function') {
          const bound = ctx.locale.bind(LOCALE_NS);
          if (typeof bound === 'function') {
            translate = (key, params) => {
              let value = key;
              try { value = bound(key, params); } catch (_error) { value = key; }
              // If the dictionary registration failed or the namespace is
              // missing, keep the page readable with the built-in English copy.
              if (value === key && hasOwn(STRINGS.en, key)) value = STRINGS.en[key];
              return formatMessage(value, params);
            };
          }
        }
      } catch (error) {
        reportWarning(ctx, 'locale setup failed', error);
      }

      // Settings page: optional services only; top-level inject stays limited to
      // slots and locale so an absent configForms never blocks the WSL preset.
      try {
        ctx.inject(['configForms', 'slots', 'locale'], scope => {
          try {
            registerPolicySettings(scope, translate);
          } catch (error) {
            reportWarning(scope, 'policy settings page registration failed', error);
          }
        });
      } catch (error) {
        reportWarning(ctx, 'policy settings page injection failed', error);
      }

      // Native GitHub update controls. installGithubUpdater performs its own
      // scoped inject for remote services; failure here never affects the WSL
      // Host rows or the policy settings page.
      try {
        createGithubUpdaterToolkit(React).installGithubUpdater(ctx, React, {
          packageName: 'dsh-standard-wsl',
          repo: 'dsh-standard-wsl',
          // Legacy repository name retained so copies installed from the old
          // GitHub repository can still be recognized for one-click updates.
          repos: ['dsh-standard-wsl-roy'],
        });
      } catch (error) {
        reportWarning(ctx, 'GitHub updater installation failed', error);
      }
    }

    module.exports = { inject: ['slots', 'locale'], apply };
    return module.exports;
  },
});
