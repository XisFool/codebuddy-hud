'use strict';

const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { registerHooks } = require('node:module');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const EXPECTED_VERSION = "2.190.0";
const EXPECTED_BUNDLE_SHA256 = "f388d9bc8c1b091bf930bb3857eb549f67759668394fe57a9f1aa02ed51cfe91";

function replaceUnique(source, original, replacement) {
  const offset = source.indexOf(original);
  if (offset === -1 || source.indexOf(original, offset + original.length) !== -1) {
    throw new Error('Expected exactly one patch site');
  }
  return source.slice(0, offset) + replacement + source.slice(offset + original.length);
}

function addHudEffort(source) {
  // These private module names belong to the verified CodeBuddy bundle.
  const agentExports = 'ec.d(el,{QYL:()=>rq.AgentNames,AgentService:()=>rq.AgentService,b7D:()=>ay.b7,Rqu:()=>nk.Rq});';
  source = replaceUnique(
    source,
    agentExports,
    agentExports.replace('Rqu:()=>nk.Rq', 'Rqu:()=>nk.Rq,hudConfigureThinking:()=>il.prototype.configureThinkingSettings'),
  );

  const modelField = 'model:{id:eu,display_name:await this.getModelDisplayName(eu)},workspace:';
  source = replaceUnique(
    source,
    modelField,
    modelField.replace(',workspace:', ',reasoning_effort:await this.resolveHudEffort(eA,eu),workspace:'),
  );

  const endOfStatusCollector = '...this.collectTeamData()}}getProjectDir(){';
  const resolveEffort = `
  async resolveHudEffort(session, frameModel) {
    if (!session || !frameModel) return;

    try {
      const { ModelUtils } = ec(117469);
      const { hudConfigureThinking } = ec(741498);
      const model = await ModelUtils.getCurrentModel(session);
      if (!model?.supportsReasoning) return;

      // Use the same effort calculation as a model request, on a throwaway agent.
      const agent = { modelSettings: {} };
      const quiet = () => {};
      await hudConfigureThinking.call({
        sessionManager: this.sessionManager,
        settingsManager: this.settingsManager,
        logger: { info: quiet, debug: quiet, warn: quiet }
      }, agent, model, session);

      const current = this.sessionManager.sessionSubject.value;
      const currentModel = current?.requestOptions?.model ?? current?.options?.model ?? frameModel;
      if (current?.id !== session.id || currentModel !== frameModel) return;
      if (current.meta?.workflowEffortLevel === 'ultracode') return 'ultracode';
      return agent.modelSettings.reasoning?.effort;
    } catch {
      // Leave the regular status line usable if host state is unavailable.
    }
  }
`;
  source = replaceUnique(
    source,
    endOfStatusCollector,
    endOfStatusCollector.replace('getProjectDir(){', resolveEffort + 'getProjectDir(){'),
  );

  const originalSetter = 'setOverrideThinking(eA,el){if(null===el)return void this.overrideThinking.delete(eA);if(!1===el.thinkingEnabled)return void this.overrideThinking.set(eA,{thinkingEnabled:!1});this.overrideThinking.set(eA,{...el})}';
  const notifyingSetter = `setOverrideThinking(sessionId, override) {
    const previous = this.overrideThinking.get(sessionId);
    if (override === null) {
      this.overrideThinking.delete(sessionId);
    } else if (override.thinkingEnabled === false) {
      this.overrideThinking.set(sessionId, { thinkingEnabled: false });
    } else {
      this.overrideThinking.set(sessionId, { ...override });
    }

    const current = this.overrideThinking.get(sessionId);
    if (previous?.reasoningEffort !== current?.reasoningEffort ||
        previous?.thinkingEnabled !== current?.thinkingEnabled ||
        previous?.maxThinkingTokens !== current?.maxThinkingTokens) {
      // This bundle uses this notification to refresh the current status line.
      this.runtimeModelChanged.next(sessionId);
    }
  }`;
  return replaceUnique(source, originalSetter, notifyingSetter);
}

function loadBridge() {
  if (typeof registerHooks !== 'function' || !process.argv[1]) return;
  const packageDir = path.dirname(path.dirname(process.argv[1]));
  const manifest = JSON.parse(readFileSync(path.join(packageDir, 'package.json'), 'utf8'));
  if (manifest.name !== '@tencent-ai/codebuddy-code' || manifest.version !== EXPECTED_VERSION) return;

  const bundlePath = path.join(packageDir, 'dist', 'codebuddy.js');
  const bundleURL = pathToFileURL(bundlePath).href;
  const hook = registerHooks({
    load(url, context, nextLoad) {
      const original = nextLoad(url, context);
      if (url !== bundleURL) return original;

      try {
        hook.deregister();
        // Verify the bytes at load time too, in case the package changed after launch.
        const source = Buffer.from(original.source ?? readFileSync(bundlePath));
        if (createHash('sha256').update(source).digest('hex') !== EXPECTED_BUNDLE_SHA256) {
          return original;
        }
        return { ...original, source: addHudEffort(source.toString('utf8')) };
      } catch {
        return original;
      }
    },
  });
}

try {
  loadBridge();
} catch {
  // CodeBuddy can start with its standard behavior.
}
